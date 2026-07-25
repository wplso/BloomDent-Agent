from __future__ import annotations

import math
import threading
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn as nn
from torchvision.models import mobilenet_v3_small
from torchvision.models.detection import MaskRCNN, fasterrcnn_mobilenet_v3_large_fpn
from torchvision.models.detection.faster_rcnn import FastRCNNPredictor
from torchvision.models.detection.mask_rcnn import MaskRCNNHeads, MaskRCNNPredictor
from torchvision.ops import MultiScaleRoIAlign

from app.config import Settings
from app.occlusion import calculate_arch_complexity, calculate_occlusion_complexity


POSITION_LABELS = {"upper": "상악", "front": "정면", "lower": "하악"}


@dataclass
class ImageAnalysis:
    position: str
    result: dict
    rendered_jpeg: bytes


def select_device(requested: str) -> torch.device:
    if requested != "auto":
        return torch.device(requested)
    if torch.cuda.is_available():
        return torch.device("cuda")
    # Torchvision Mask R-CNN still uses operations that can hang or fail on MPS.
    # Keep MPS available as an explicit opt-in, but prefer the reliable CPU path on macOS.
    return torch.device("cpu")


def build_segmentation_model() -> nn.Module:
    detector = fasterrcnn_mobilenet_v3_large_fpn(weights=None, weights_backbone=None)
    mask_roi_pool = MultiScaleRoIAlign(
        featmap_names=["0", "1", "2", "3"], output_size=28, sampling_ratio=2
    )
    mask_head = MaskRCNNHeads(detector.backbone.out_channels, [256] * 4, dilation=1)
    mask_predictor = MaskRCNNPredictor(256, 256, 2)
    model = MaskRCNN(
        detector.backbone,
        num_classes=None,
        rpn_anchor_generator=detector.rpn.anchor_generator,
        rpn_head=detector.rpn.head,
        box_roi_pool=detector.roi_heads.box_roi_pool,
        box_head=detector.roi_heads.box_head,
        box_predictor=detector.roi_heads.box_predictor,
        mask_roi_pool=mask_roi_pool,
        mask_head=mask_head,
        mask_predictor=mask_predictor,
    )
    box_features = model.roi_heads.box_predictor.cls_score.in_features
    model.roi_heads.box_predictor = FastRCNNPredictor(box_features, 2)
    model.roi_heads.mask_roi_pool = mask_roi_pool
    mask_features = model.roi_heads.mask_predictor.conv5_mask.in_channels
    model.roi_heads.mask_predictor = MaskRCNNPredictor(mask_features, 256, 2)
    model.transform.min_size = (768, 896, 1024)
    model.transform.max_size = 1600
    model.roi_heads.detections_per_img = 40
    model.roi_heads.score_thresh = 0.05
    return model


def build_caries_classifier() -> nn.Module:
    model = mobilenet_v3_small(weights=None)
    model.classifier[3] = nn.Linear(model.classifier[3].in_features, 1)
    return model


class DentalAnalyzer:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.device = select_device(settings.device)
        self._lock = threading.Lock()

        segmentation_checkpoint = self._load_checkpoint(settings.segmentation_model_path)
        self.segmentation_model = build_segmentation_model()
        self.segmentation_model.load_state_dict(segmentation_checkpoint["model"])
        self.segmentation_model.to(self.device).eval()
        self.mask_threshold = float(segmentation_checkpoint.get("mask_threshold", 0.5))
        self.checkpoint_metrics = segmentation_checkpoint.get("metrics", {})

        caries_checkpoint = self._load_caries_checkpoint(settings.caries_model_path)
        self.caries_model = build_caries_classifier()
        self.caries_model.load_state_dict(caries_checkpoint["model"])
        self.caries_model.to(self.device).eval()
        checkpoint_config = caries_checkpoint.get("config", {})
        self.caries_crop_size = int(checkpoint_config.get("crop_size", 224))
        checkpoint_threshold = float(caries_checkpoint.get("threshold", 0.5))
        self.caries_threshold = (
            float(settings.caries_threshold)
            if settings.caries_threshold is not None
            else checkpoint_threshold
        )
        if not 0.0 <= self.caries_threshold <= 1.0:
            raise ValueError("CARIES_THRESHOLD must be between 0 and 1")

    @staticmethod
    def _load_checkpoint(path: Path) -> dict:
        if not path.is_file():
            raise FileNotFoundError(f"model checkpoint not found: {path}")
        checkpoint = torch.load(path, map_location="cpu", weights_only=True)
        if not isinstance(checkpoint, dict) or "model" not in checkpoint:
            raise ValueError(f"invalid segmentation checkpoint: {path}")
        return checkpoint

    @staticmethod
    def _load_caries_checkpoint(path: Path) -> dict:
        if not path.is_file():
            raise FileNotFoundError(f"caries model checkpoint not found: {path}")
        checkpoint = torch.load(path, map_location="cpu", weights_only=True)
        if not isinstance(checkpoint, dict):
            raise ValueError(f"invalid caries checkpoint: {path}")

        if "model" in checkpoint:
            state = checkpoint["model"]
            metadata = checkpoint
        else:
            state = checkpoint
            metadata = {"model": state}
        if not isinstance(state, dict):
            raise ValueError(f"invalid caries model state: {path}")

        output_weight = state.get("classifier.3.weight")
        if not isinstance(output_weight, torch.Tensor) or tuple(output_weight.shape) != (1, 1024):
            raise ValueError(
                "caries checkpoint must be a one-logit torchvision MobileNetV3-Small model"
            )
        return metadata

    @torch.inference_mode()
    def analyze(self, image_bytes: bytes, position: str) -> ImageAnalysis:
        with self._lock:
            return self._analyze_locked(image_bytes, position)

    def _decode(self, image_bytes: bytes) -> np.ndarray:
        bgr = cv2.imdecode(np.frombuffer(image_bytes, np.uint8), cv2.IMREAD_COLOR)
        if bgr is None:
            raise ValueError("unsupported or corrupt image")
        height, width = bgr.shape[:2]
        if height * width > self.settings.max_image_pixels:
            raise ValueError(
                f"image is too large: {width}x{height} exceeds "
                f"{self.settings.max_image_pixels} pixels"
            )
        return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)

    def _analyze_locked(self, image_bytes: bytes, position: str) -> ImageAnalysis:
        rgb = self._decode(image_bytes)
        original_shape = rgb.shape[:2]
        prediction = self._predict_segmentation(rgb)
        original_detection = self._filter_prediction(prediction, position)
        original_quality = self._segmentation_quality(*original_detection)

        adapted_rgb, crop_box, actions, photo_metrics = self._adapt_phone_photo(
            rgb, position, prediction
        )
        selected_detection = original_detection
        selected_quality = original_quality
        if crop_box is not None or actions:
            adapted_prediction = self._predict_segmentation(adapted_rgb)
            adapted_detection = self._filter_prediction(adapted_prediction, position)
            adapted_quality = self._segmentation_quality(*adapted_detection)
            enough_teeth = len(adapted_detection[0]) >= min(8, max(1, len(original_detection[0]) - 3))
            if enough_teeth and adapted_quality >= original_quality - 0.015:
                rgb = adapted_rgb
                selected_detection = adapted_detection
                selected_quality = adapted_quality
            else:
                crop_box = None
                actions = []

        boxes, masks, detection_scores = selected_detection
        order = self._instance_order(boxes, position)
        boxes, masks, detection_scores = boxes[order], masks[order], detection_scores[order]
        probabilities = self._classify_crops(rgb, boxes)
        decayed = probabilities >= self.caries_threshold
        rendered = self._render(rgb, boxes, masks, detection_scores, probabilities, decayed)
        occlusion_complexity = (
            calculate_occlusion_complexity(boxes, detection_scores)
            if position == "front"
            else calculate_arch_complexity(boxes, detection_scores, position)
        )

        preprocessing = {
            "mode": "phone_domain_adaptation" if actions else "original",
            "actions": actions or ["원본 유지"],
            "original_size": {
                "width": int(original_shape[1]),
                "height": int(original_shape[0]),
            },
            "processed_size": {"width": int(rgb.shape[1]), "height": int(rgb.shape[0])},
            "crop_box": list(crop_box) if crop_box is not None else None,
            "original_quality_score": round(float(original_quality), 4),
            "selected_quality_score": round(float(selected_quality), 4),
            "photo_metrics": photo_metrics,
            "warnings": self._quality_warnings(photo_metrics),
        }

        count = int(len(boxes))
        cavity_count = int(decayed.sum())
        locations = [
            f"{POSITION_LABELS[position]} 이미지 {index + 1}번 치아"
            for index, is_decayed in enumerate(decayed)
            if is_decayed
        ]
        confidence = self._confidence(detection_scores, probabilities)
        overall_score = round(max(0.0, 10.0 * (1.0 - cavity_count / max(1, count))), 1)
        result = {
            "image_type": position,
            "preprocessing": preprocessing,
            "occlusion_status": (
                f"시각적 복잡도 {occlusion_complexity['grade']}"
                if occlusion_complexity
                else "평가 불가"
            ),
            "occlusion_comment": (
                f"정면 2D 치아 좌표 기반 복잡도 {occlusion_complexity['score']}/100입니다. "
                "치과 교합 진단이 아닌 화면상 배열 복잡도입니다."
                if occlusion_complexity
                else "치아 좌표가 충분하지 않아 복잡도를 계산하지 못했습니다."
            ),
            "occlusion_complexity": occlusion_complexity,
            "cavity_detected": bool(cavity_count),
            "cavity_locations": locations,
            "cavity_comment": (
                f"검출된 치아 {count}개 중 충치 의심 치아 {cavity_count}개입니다. "
                "AI 결과는 참고용이며 치과의사의 진단이 필요합니다."
            ),
            "overall_score": overall_score,
            "recommendations": self._recommendations(cavity_count, count),
            "ai_confidence": confidence,
            "detected_teeth": count,
            "normal_teeth": count - cavity_count,
            "decayed_teeth": cavity_count,
            "teeth": [
                {
                    "index": index + 1,
                    "box": [round(float(value), 1) for value in box],
                    "segmentation_score": round(float(score), 4),
                    "caries_probability": round(float(probability), 4),
                    "status": "caries_suspected" if is_decayed else "normal",
                }
                for index, (box, score, probability, is_decayed) in enumerate(
                    zip(boxes, detection_scores, probabilities, decayed)
                )
            ],
        }
        ok, encoded = cv2.imencode(
            ".jpg", cv2.cvtColor(rendered, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92]
        )
        if not ok:
            raise RuntimeError("failed to encode result image")
        return ImageAnalysis(position=position, result=result, rendered_jpeg=encoded.tobytes())

    def _predict_segmentation(self, rgb: np.ndarray) -> dict[str, torch.Tensor]:
        image = torch.from_numpy(rgb.copy()).permute(2, 0, 1).float().div(255).to(self.device)
        return self.segmentation_model([image])[0]

    def _filter_prediction(
        self, prediction: dict[str, torch.Tensor], position: str
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        scores = prediction["scores"].detach().float().cpu().numpy()
        boxes_all = prediction["boxes"].detach().float().cpu().numpy()
        keep_mask = scores >= self.settings.score_threshold
        if position == "front" and len(boxes_all):
            image_height = int(prediction["masks"].shape[-2])
            centers_y = (boxes_all[:, 1] + boxes_all[:, 3]) * 0.5
            # Partially occluded lower side teeth score lower in phone photos. Admit them
            # only below the bite line; this avoids lowering the threshold globally.
            lower_side_candidate = (scores >= 0.20) & (centers_y >= image_height * 0.48)
            keep_mask |= lower_side_candidate
        keep = np.flatnonzero(keep_mask)
        boxes = prediction["boxes"][keep].detach().float().cpu().numpy()
        masks = (
            prediction["masks"][keep, 0].detach().float().cpu().numpy()
            >= self.mask_threshold
        )
        detection_scores = scores[keep]
        if position == "front" and len(masks) > 1:
            boxes, masks, detection_scores = self._resolve_front_overlaps(
                boxes, masks, detection_scores
            )
        return boxes, masks, detection_scores

    @staticmethod
    def _resolve_front_overlaps(
        boxes: np.ndarray, masks: np.ndarray, scores: np.ndarray
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        masks = masks.copy()
        boxes = boxes.copy()
        areas = masks.reshape(len(masks), -1).sum(axis=1).astype(np.int64)

        # A phone-view failure mode is a large mask covering two adjacent teeth while a
        # second, smaller prediction isolates one of them. Recover both teeth by carving
        # the reliable smaller instance out of the combined mask instead of dropping it.
        resolved_large: set[int] = set()
        for first in range(len(masks)):
            for second in range(first + 1, len(masks)):
                large, small = (first, second) if areas[first] >= areas[second] else (second, first)
                if large in resolved_large or areas[small] == 0:
                    continue
                intersection = int(np.logical_and(masks[large], masks[small]).sum())
                containment = intersection / max(1, int(areas[small]))
                area_ratio = float(areas[large]) / max(1, int(areas[small]))
                if containment < 0.82 or area_ratio < 1.80:
                    continue
                expanded_small = cv2.dilate(
                    masks[small].astype(np.uint8), np.ones((3, 3), np.uint8), iterations=2
                ).astype(bool)
                remainder = np.logical_and(masks[large], ~expanded_small).astype(np.uint8)
                component_count, labels, stats, _ = cv2.connectedComponentsWithStats(
                    remainder, connectivity=8
                )
                if component_count <= 1:
                    continue
                component = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
                recovered = labels == component
                recovered_area = int(recovered.sum())
                if recovered_area < max(96, int(areas[large] * 0.32)):
                    continue
                ys, xs = np.where(recovered)
                masks[large] = recovered
                boxes[large] = [xs.min(), ys.min(), xs.max() + 1, ys.max() + 1]
                areas[large] = recovered_area
                resolved_large.add(large)

        candidates = sorted(range(len(masks)), key=lambda index: int(areas[index]), reverse=True)
        kept: list[int] = []
        for index in candidates:
            center = np.asarray(
                [(boxes[index, 0] + boxes[index, 2]) / 2, (boxes[index, 1] + boxes[index, 3]) / 2]
            )
            duplicate = False
            for other in kept:
                intersection = int(np.logical_and(masks[index], masks[other]).sum())
                containment = intersection / max(1, int(min(areas[index], areas[other])))
                other_center = np.asarray(
                    [(boxes[other, 0] + boxes[other, 2]) / 2, (boxes[other, 1] + boxes[other, 3]) / 2]
                )
                smaller_diagonal = min(
                    float(np.linalg.norm(boxes[index, 2:] - boxes[index, :2])),
                    float(np.linalg.norm(boxes[other, 2:] - boxes[other, :2])),
                )
                if containment >= 0.82 and np.linalg.norm(center - other_center) <= smaller_diagonal * 0.52:
                    duplicate = True
                    break
            if not duplicate:
                kept.append(index)
        kept_array = np.asarray(sorted(kept), dtype=int)
        return boxes[kept_array], masks[kept_array], scores[kept_array]

    @staticmethod
    def _instance_order(boxes: np.ndarray, position: str) -> np.ndarray:
        if not len(boxes):
            return np.asarray([], dtype=int)
        centers_x = (boxes[:, 0] + boxes[:, 2]) * 0.5
        if position != "front" or len(boxes) < 4:
            return np.argsort(centers_x)
        centers_y = (boxes[:, 1] + boxes[:, 3]) * 0.5
        low, high = float(centers_y.min()), float(centers_y.max())
        for _ in range(12):
            low_group = np.abs(centers_y - low) <= np.abs(centers_y - high)
            if low_group.all() or (~low_group).all():
                break
            low = float(centers_y[low_group].mean())
            high = float(centers_y[~low_group].mean())
        upper = np.flatnonzero(low_group)
        lower = np.flatnonzero(~low_group)
        return np.concatenate((upper[np.argsort(centers_x[upper])], lower[np.argsort(centers_x[lower])]))

    def _adapt_phone_photo(
        self, rgb: np.ndarray, position: str, coarse_prediction: dict[str, torch.Tensor]
    ) -> tuple[np.ndarray, tuple[int, int, int, int] | None, list[str], dict]:
        """Normalize phone photos to the tighter composition used by the training set.

        A low-threshold first pass localizes the whole dental arch. The crop is accepted only
        when the second pass preserves enough teeth and improves the segmentation quality.
        Photometric correction is intentionally conservative to avoid creating false caries.
        """
        height, width = rgb.shape[:2]
        metrics = self._photo_metrics(rgb)
        scores = coarse_prediction["scores"].detach().float().cpu().numpy()
        boxes = coarse_prediction["boxes"].detach().float().cpu().numpy()
        coarse_boxes = boxes[scores >= min(0.15, self.settings.score_threshold)]
        actions: list[str] = []
        crop_box: tuple[int, int, int, int] | None = None
        adapted = rgb

        if len(coarse_boxes) >= 4:
            x1, y1 = coarse_boxes[:, :2].min(axis=0)
            x2, y2 = coarse_boxes[:, 2:].max(axis=0)
            box_width, box_height = x2 - x1, y2 - y1
            pad_x = box_width * 0.16
            pad_y = box_height * (0.35 if position == "front" else 0.18)
            left = max(0, int(x1 - pad_x))
            top = max(0, int(y1 - pad_y))
            right = min(width, int(math.ceil(x2 + pad_x)))
            bottom = min(height, int(math.ceil(y2 + pad_y)))
            area_fraction = (right - left) * (bottom - top) / max(1, width * height)
            if 0.22 <= area_fraction <= 0.88 and right - left >= 320 and bottom - top >= 240:
                crop_box = (left, top, right, bottom)
                adapted = rgb[top:bottom, left:right].copy()
                actions.append("치열 영역 자동 탐색 및 구강 ROI 재구성")

        if metrics["luminance"] < 75 or metrics["luminance"] > 195:
            target = 132.0
            observed = float(np.clip(metrics["luminance"] / 255.0, 0.01, 0.995))
            gamma = float(np.clip(math.log(target / 255) / math.log(observed), 0.72, 1.35))
            table = np.asarray([((value / 255.0) ** gamma) * 255 for value in range(256)], np.uint8)
            adapted = cv2.LUT(adapted, table)
            actions.append("노출 감마 보정")

        channel_means = np.asarray(metrics["channel_means"], np.float32)
        # Oral photos are naturally red-dominant. Correct only an extreme cast and keep
        # the gains narrow so healthy tissue color is not neutralized into cyan/green.
        if channel_means.max() / max(1.0, float(channel_means.min())) > 1.75:
            target = float(channel_means.mean())
            gains = np.clip(target / np.maximum(channel_means, 1.0), 0.90, 1.10)
            adapted = np.clip(adapted.astype(np.float32) * gains[None, None, :], 0, 255).astype(np.uint8)
            actions.append("제한적 화이트밸런스 보정")

        return adapted, crop_box, actions, metrics

    @staticmethod
    def _photo_metrics(rgb: np.ndarray) -> dict:
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        means = rgb.reshape(-1, 3).mean(axis=0)
        return {
            "luminance": round(float(gray.mean()), 2),
            "contrast": round(float(gray.std()), 2),
            "sharpness": round(float(cv2.Laplacian(gray, cv2.CV_64F).var()), 2),
            "glare_ratio": round(float((gray >= 245).mean()), 4),
            "channel_means": [round(float(value), 2) for value in means],
        }

    @staticmethod
    def _quality_warnings(metrics: dict) -> list[str]:
        warnings = []
        if metrics["sharpness"] < 12:
            warnings.append("사진이 흐립니다. 카메라 초점을 치아에 맞춰 다시 촬영해 주세요.")
        if metrics["luminance"] < 65:
            warnings.append("사진이 너무 어둡습니다. 정면에서 조명을 추가해 주세요.")
        elif metrics["luminance"] > 205:
            warnings.append("사진이 너무 밝습니다. 플래시 반사를 줄여 주세요.")
        if metrics["glare_ratio"] > 0.08:
            warnings.append("강한 반사광이 감지되었습니다. 플래시 각도를 바꿔 주세요.")
        return warnings

    @staticmethod
    def _segmentation_quality(
        boxes: np.ndarray, masks: np.ndarray, scores: np.ndarray
    ) -> float:
        if not len(scores):
            return 0.0
        # View-specific recovery candidates below the normal threshold should not lower
        # the routing score; quality is judged by the stable core detections.
        core_scores = scores[scores >= 0.35]
        mean_score = float(core_scores.mean()) if len(core_scores) else float(scores.mean())
        count_score = min(1.0, len(scores) / 12.0)
        height, width = masks.shape[-2:]
        border = max(2, int(min(height, width) * 0.006))
        touching = [
            bool(mask[:border].any() or mask[-border:].any() or mask[:, :border].any() or mask[:, -border:].any())
            for mask in masks
        ]
        border_score = 1.0 - float(np.mean(touching))
        return 0.72 * mean_score + 0.20 * count_score + 0.08 * border_score

    def _classify_crops(self, rgb: np.ndarray, boxes: np.ndarray) -> np.ndarray:
        if not len(boxes):
            return np.zeros(0, np.float32)
        mean = torch.tensor([0.485, 0.456, 0.406])[:, None, None]
        std = torch.tensor([0.229, 0.224, 0.225])[:, None, None]
        height, width = rgb.shape[:2]
        crops = []
        for x1, y1, x2, y2 in boxes:
            x1, y1 = max(0, int(x1)), max(0, int(y1))
            x2, y2 = min(width, int(math.ceil(x2))), min(height, int(math.ceil(y2)))
            if x2 <= x1 or y2 <= y1:
                continue
            crop = cv2.resize(
                rgb[y1:y2, x1:x2],
                (self.caries_crop_size, self.caries_crop_size),
                interpolation=cv2.INTER_AREA,
            )
            tensor = torch.from_numpy(crop.copy()).permute(2, 0, 1).float().div(255)
            crops.append((tensor - mean) / std)
        if len(crops) != len(boxes):
            raise RuntimeError("segmentation returned an invalid tooth bounding box")
        logits = self.caries_model(torch.stack(crops).to(self.device)).flatten()
        return logits.sigmoid().float().cpu().numpy()

    @staticmethod
    def _confidence(scores: np.ndarray, probabilities: np.ndarray) -> float:
        if not len(scores):
            return 0.0
        detection = float(scores.mean())
        classification = float((np.abs(probabilities - 0.5) * 2).mean())
        return round(min(100.0, max(0.0, 100 * (0.7 * detection + 0.3 * classification))), 1)

    @staticmethod
    def _recommendations(cavity_count: int, detected_count: int) -> str:
        if detected_count == 0:
            return "사진 촬영 상태를 확인해 다시 촬영하고, 증상이 있다면 치과 검진을 받으세요."
        if cavity_count:
            return "충치 의심 부위의 정확한 확인을 위해 치과 검진을 예약하고, 불소치약으로 하루 두 번 양치하세요."
        return "현재 사진에서 충치 의심 치아는 없지만, 정기 검진과 불소치약을 이용한 양치를 유지하세요."

    @staticmethod
    def _render(
        rgb: np.ndarray,
        boxes: np.ndarray,
        masks: np.ndarray,
        scores: np.ndarray,
        probabilities: np.ndarray,
        decayed: np.ndarray,
    ) -> np.ndarray:
        rendered = rgb.copy()
        overlay = np.zeros_like(rendered)
        for is_decayed, mask in zip(decayed, masks):
            overlay[mask] = (255, 30, 30) if is_decayed else (20, 230, 20)
        rendered = cv2.addWeighted(rendered, 0.72, overlay, 0.28, 0)
        for index, (box, mask, score, probability, is_decayed) in enumerate(
            zip(boxes, masks, scores, probabilities, decayed), 1
        ):
            color = (255, 30, 30) if is_decayed else (20, 230, 20)
            contours, _ = cv2.findContours(
                mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
            )
            cv2.drawContours(rendered, contours, -1, color, 1, cv2.LINE_AA)
            moments = cv2.moments(mask.astype(np.uint8))
            if moments["m00"]:
                badge_x = int(moments["m10"] / moments["m00"])
                badge_y = int(moments["m01"] / moments["m00"])
            else:
                x1, y1, x2, y2 = map(int, box)
                badge_x, badge_y = (x1 + x2) // 2, (y1 + y2) // 2
            radius = max(9, int(min(rendered.shape[:2]) * 0.012))
            badge_color = (184, 45, 45) if is_decayed else (12, 104, 88)
            cv2.circle(rendered, (badge_x, badge_y), radius, badge_color, -1, cv2.LINE_AA)
            label = str(index)
            text_size, _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.38, 1)
            cv2.putText(
                rendered,
                label,
                (badge_x - text_size[0] // 2, badge_y + text_size[1] // 2),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.38,
                (255, 255, 255),
                1,
                cv2.LINE_AA,
            )
        return rendered
