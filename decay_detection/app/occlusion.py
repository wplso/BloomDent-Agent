from __future__ import annotations

import numpy as np


def _split_rows(boxes: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    centers_y = (boxes[:, 1] + boxes[:, 3]) * 0.5
    low, high = float(centers_y.min()), float(centers_y.max())
    low_group = np.ones(len(boxes), dtype=bool)
    for _ in range(16):
        low_group = np.abs(centers_y - low) <= np.abs(centers_y - high)
        if low_group.all() or (~low_group).all():
            break
        next_low = float(centers_y[low_group].mean())
        next_high = float(centers_y[~low_group].mean())
        if abs(next_low - low) + abs(next_high - high) < 0.01:
            break
        low, high = next_low, next_high
    return np.flatnonzero(low_group), np.flatnonzero(~low_group)


def _alignment_irregularity(boxes: np.ndarray, scores: np.ndarray, upper: bool) -> float:
    if len(boxes) < 4:
        return 0.0
    centers_x = (boxes[:, 0] + boxes[:, 2]) * 0.5
    heights = np.maximum(1.0, boxes[:, 3] - boxes[:, 1])
    bite_edge = boxes[:, 3] if upper else boxes[:, 1]
    x_scale = max(1.0, float(np.ptp(centers_x)))
    normalized_x = (centers_x - float(centers_x.mean())) / x_scale
    weights = np.clip(scores, 0.20, 1.0)
    coefficients = np.polyfit(normalized_x, bite_edge, deg=2, w=weights)
    fitted = np.polyval(coefficients, normalized_x)
    normalized_error = np.abs(bite_edge - fitted) / float(np.median(heights))
    return float(np.clip(np.average(normalized_error, weights=weights) / 0.22, 0.0, 1.0))


def _spacing_irregularity(boxes: np.ndarray) -> float:
    if len(boxes) < 4:
        return 0.0
    order = np.argsort((boxes[:, 0] + boxes[:, 2]) * 0.5)
    ordered = boxes[order]
    centers = (ordered[:, 0] + ordered[:, 2]) * 0.5
    widths = np.maximum(1.0, ordered[:, 2] - ordered[:, 0])
    average_neighbor_width = (widths[:-1] + widths[1:]) * 0.5
    normalized_gaps = np.diff(centers) / average_neighbor_width
    median_gap = float(np.median(normalized_gaps))
    robust_deviation = float(np.median(np.abs(normalized_gaps - median_gap)))
    return float(np.clip(robust_deviation / max(0.12, abs(median_gap) * 0.38), 0.0, 1.0))


def _adjacent_overlap(boxes: np.ndarray) -> float:
    if len(boxes) < 2:
        return 0.0
    order = np.argsort((boxes[:, 0] + boxes[:, 2]) * 0.5)
    ordered = boxes[order]
    overlaps = []
    for left, right in zip(ordered[:-1], ordered[1:]):
        overlap = max(0.0, float(min(left[2], right[2]) - max(left[0], right[0])))
        smaller_width = max(1.0, float(min(left[2] - left[0], right[2] - right[0])))
        overlaps.append(overlap / smaller_width)
    return float(np.clip(np.mean(overlaps) / 0.34, 0.0, 1.0))


def _left_right_asymmetry(boxes: np.ndarray) -> float:
    if len(boxes) < 4:
        return 0.0
    order = np.argsort((boxes[:, 0] + boxes[:, 2]) * 0.5)
    ordered = boxes[order]
    widths = np.maximum(1.0, ordered[:, 2] - ordered[:, 0])
    heights = np.maximum(1.0, ordered[:, 3] - ordered[:, 1])
    areas = widths * heights
    pair_count = len(areas) // 2
    differences = [
        abs(float(np.log(areas[index] / areas[-index - 1])))
        for index in range(pair_count)
    ]
    return float(np.clip(np.median(differences) / 0.75, 0.0, 1.0))


def _arch_alignment_irregularity(boxes: np.ndarray, scores: np.ndarray) -> float:
    if len(boxes) < 6:
        return 0.0
    centers_x = (boxes[:, 0] + boxes[:, 2]) * 0.5
    centers_y = (boxes[:, 1] + boxes[:, 3]) * 0.5
    heights = np.maximum(1.0, boxes[:, 3] - boxes[:, 1])
    x_scale = max(1.0, float(np.ptp(centers_x)))
    normalized_x = (centers_x - float(centers_x.mean())) / x_scale
    weights = np.clip(scores, 0.20, 1.0)
    # A fourth-order curve follows the perspective-distorted U-shaped dental arch
    # without treating normal curvature as misalignment.
    coefficients = np.polyfit(normalized_x, centers_y, deg=min(4, len(boxes) - 2), w=weights)
    fitted = np.polyval(coefficients, normalized_x)
    normalized_error = np.abs(centers_y - fitted) / float(np.median(heights))
    return float(np.clip(np.average(normalized_error, weights=weights) / 0.40, 0.0, 1.0))


def _arch_spacing_irregularity(boxes: np.ndarray) -> float:
    if len(boxes) < 4:
        return 0.0
    order = np.argsort((boxes[:, 0] + boxes[:, 2]) * 0.5)
    ordered = boxes[order]
    centers = np.column_stack(
        ((ordered[:, 0] + ordered[:, 2]) * 0.5, (ordered[:, 1] + ordered[:, 3]) * 0.5)
    )
    widths = np.maximum(1.0, ordered[:, 2] - ordered[:, 0])
    neighbor_width = (widths[:-1] + widths[1:]) * 0.5
    normalized_distances = np.linalg.norm(np.diff(centers, axis=0), axis=1) / neighbor_width
    median_distance = float(np.median(normalized_distances))
    deviation = float(np.median(np.abs(normalized_distances - median_distance)))
    return float(np.clip(deviation / max(0.12, abs(median_distance) * 0.36), 0.0, 1.0))


def _arch_adjacent_crowding(boxes: np.ndarray) -> float:
    if len(boxes) < 2:
        return 0.0
    order = np.argsort((boxes[:, 0] + boxes[:, 2]) * 0.5)
    ordered = boxes[order]
    centers = np.column_stack(
        ((ordered[:, 0] + ordered[:, 2]) * 0.5, (ordered[:, 1] + ordered[:, 3]) * 0.5)
    )
    widths = np.maximum(1.0, ordered[:, 2] - ordered[:, 0])
    neighbor_width = (widths[:-1] + widths[1:]) * 0.5
    normalized_distances = np.linalg.norm(np.diff(centers, axis=0), axis=1) / neighbor_width
    crowding = np.maximum(0.0, 0.65 - normalized_distances) / 0.35
    return float(np.clip(np.mean(crowding), 0.0, 1.0))


def grade_for_score(score: float) -> str:
    if score < 25:
        return "낮음"
    if score < 50:
        return "보통"
    if score < 70:
        return "높음"
    return "매우 높음"


def calculate_occlusion_complexity(boxes: np.ndarray, scores: np.ndarray) -> dict | None:
    """Estimate visual alignment complexity from front-view instance coordinates.

    This is a geometric screening score, not a diagnosis of malocclusion. Low-confidence
    detections remain visible in the result but are excluded from curve fitting.
    """
    if len(boxes) < 8:
        return None
    upper_indices, lower_indices = _split_rows(boxes)
    if len(upper_indices) < 4 or len(lower_indices) < 4:
        return None

    stable = scores >= 0.35
    upper_stable = upper_indices[stable[upper_indices]]
    lower_stable = lower_indices[stable[lower_indices]]
    if len(upper_stable) < 4:
        upper_stable = upper_indices
    if len(lower_stable) < 4:
        lower_stable = lower_indices

    alignment = np.mean(
        [
            _alignment_irregularity(boxes[upper_stable], scores[upper_stable], upper=True),
            _alignment_irregularity(boxes[lower_stable], scores[lower_stable], upper=False),
        ]
    )
    spacing = np.mean(
        [_spacing_irregularity(boxes[upper_stable]), _spacing_irregularity(boxes[lower_stable])]
    )
    overlap = np.mean(
        [_adjacent_overlap(boxes[upper_stable]), _adjacent_overlap(boxes[lower_stable])]
    )
    asymmetry = np.mean(
        [_left_right_asymmetry(boxes[upper_stable]), _left_right_asymmetry(boxes[lower_stable])]
    )
    value = float(np.clip(100 * (0.40 * alignment + 0.25 * spacing + 0.20 * overlap + 0.15 * asymmetry), 0, 100))
    score = round(value, 1)
    grade = grade_for_score(score)

    row_balance = min(len(upper_indices), len(lower_indices)) / max(
        len(upper_indices), len(lower_indices)
    )
    reliability = round(
        float(np.clip(100 * scores.mean() * (0.75 + 0.25 * row_balance), 0, 100)), 1
    )
    return {
        "score": score,
        "grade": grade,
        "reliability": reliability,
        "upper_teeth": int(len(upper_indices)),
        "lower_teeth": int(len(lower_indices)),
        "components": {
            "alignment_irregularity": round(float(alignment * 100), 1),
            "spacing_irregularity": round(float(spacing * 100), 1),
            "adjacent_overlap": round(float(overlap * 100), 1),
            "left_right_asymmetry": round(float(asymmetry * 100), 1),
        },
        "method": "front_view_2d_segmentation_geometry",
        "view": "front",
        "disclaimer": "2D 사진의 치아 배치 복잡도이며 치과 교합 진단이 아닙니다.",
    }


def calculate_arch_complexity(
    boxes: np.ndarray, scores: np.ndarray, view: str
) -> dict | None:
    """Estimate one dental arch's visual complexity from an upper/lower occlusal view."""
    if view not in {"upper", "lower"} or len(boxes) < 6:
        return None
    stable = scores >= 0.35
    stable_boxes = boxes[stable] if int(stable.sum()) >= 6 else boxes
    stable_scores = scores[stable] if int(stable.sum()) >= 6 else scores
    alignment = _arch_alignment_irregularity(stable_boxes, stable_scores)
    spacing = _arch_spacing_irregularity(stable_boxes)
    overlap = _arch_adjacent_crowding(stable_boxes)
    asymmetry = _left_right_asymmetry(stable_boxes)
    value = float(
        np.clip(
            100
            * (
                0.40 * alignment
                + 0.25 * spacing
                + 0.20 * overlap
                + 0.15 * asymmetry
            ),
            0,
            100,
        )
    )
    score = round(value, 1)
    return {
        "score": score,
        "grade": grade_for_score(score),
        "reliability": round(float(np.clip(100 * scores.mean(), 0, 100)), 1),
        "detected_teeth": int(len(boxes)),
        "components": {
            "alignment_irregularity": round(float(alignment * 100), 1),
            "spacing_irregularity": round(float(spacing * 100), 1),
            "adjacent_overlap": round(float(overlap * 100), 1),
            "left_right_asymmetry": round(float(asymmetry * 100), 1),
        },
        "method": "occlusal_view_arch_segmentation_geometry",
        "view": view,
        "disclaimer": "2D 사진의 치열 형태 복잡도이며 치과 교합 진단이 아닙니다.",
    }
