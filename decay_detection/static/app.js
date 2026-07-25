const positions = ["front", "upper", "lower"];
const labels = { front: "정면", upper: "상악", lower: "하악" };
const files = new Map();
const results = new Map();

const analyzeButton = document.querySelector("#analyzeButton");
const selectionStatus = document.querySelector("#selectionStatus");
const progressPanel = document.querySelector("#progressPanel");
const progressText = document.querySelector("#progressText");
const progressBar = document.querySelector("#progressBar");
const resultsSection = document.querySelector("#resultsSection");
const toast = document.querySelector("#toast");

document.querySelectorAll("[data-file-trigger]").forEach((button) => {
  button.addEventListener("click", () => document.querySelector(`#${button.dataset.fileTrigger}`).click());
});

positions.forEach((position) => {
  const card = document.querySelector(`[data-position="${position}"]`);
  const input = card.querySelector("input");
  const dropzone = card.querySelector(".dropzone");

  input.addEventListener("change", () => input.files[0] && setFile(position, input.files[0]));
  ["dragenter", "dragover"].forEach((eventName) => {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      card.classList.add("dragging");
    });
  });
  ["dragleave", "drop"].forEach((eventName) => {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      card.classList.remove("dragging");
    });
  });
  dropzone.addEventListener("drop", (event) => {
    const file = event.dataTransfer.files[0];
    if (file) setFile(position, file);
  });
});

function setFile(position, file) {
  if (!file.type.startsWith("image/")) return showError("이미지 파일만 선택할 수 있습니다.");
  if (file.size > 15 * 1024 * 1024) return showError("이미지는 장당 15MB 이하여야 합니다.");
  files.set(position, file);
  const card = document.querySelector(`[data-position="${position}"]`);
  const previewWrap = card.querySelector(".preview-wrap");
  card.querySelector(".dropzone").hidden = true;
  previewWrap.hidden = false;
  card.querySelector(".preview").src = URL.createObjectURL(file);
  updateSelection();
}

function updateSelection() {
  const count = files.size;
  analyzeButton.disabled = count !== 3;
  selectionStatus.textContent = count === 3
    ? "준비됐습니다. 실제 AI 모델로 세 장을 분석합니다."
    : `${count}/3장 선택됨 · ${3 - count}장을 더 선택해 주세요.`;
}

async function checkServer() {
  const state = document.querySelector("#serverState");
  try {
    const response = await fetch("/healthz");
    if (!response.ok) throw new Error();
    const data = await response.json();
    state.className = "server-state online";
    state.lastElementChild.textContent = `모델 준비됨 · ${data.device.toUpperCase()}`;
  } catch {
    state.className = "server-state offline";
    state.lastElementChild.textContent = "서버 연결 안 됨";
  }
}

analyzeButton.addEventListener("click", async () => {
  analyzeButton.disabled = true;
  results.clear();
  resultsSection.hidden = true;
  progressPanel.hidden = false;
  progressBar.style.width = "8%";
  progressPanel.scrollIntoView({ behavior: "smooth", block: "center" });

  try {
    for (let index = 0; index < positions.length; index += 1) {
      const position = positions[index];
      progressText.textContent = `${labels[position]} 사진에서 치아 경계를 찾고 있습니다… (${index + 1}/3)`;
      progressBar.style.width = `${12 + index * 29}%`;
      const result = await analyze(position, files.get(position));
      results.set(position, result);
      progressBar.style.width = `${38 + index * 30}%`;
    }
    progressText.textContent = "분석 결과를 정리하고 있습니다…";
    progressBar.style.width = "100%";
    await new Promise((resolve) => setTimeout(resolve, 350));
    renderResults();
    progressPanel.hidden = true;
    resultsSection.hidden = false;
    resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    progressPanel.hidden = true;
    analyzeButton.disabled = false;
    showError(error.message || "분석 중 오류가 발생했습니다.");
  }
});

async function analyze(position, file) {
  const form = new FormData();
  form.append("image", file);
  form.append("image_type", position);
  const response = await fetch("/api/analyze?include_result_image=true", { method: "POST", body: form });
  let data;
  try { data = await response.json(); } catch { throw new Error("서버 응답을 읽을 수 없습니다."); }
  if (!response.ok) throw new Error(data.detail || `${labels[position]} 이미지 분석에 실패했습니다.`);
  return data;
}

function renderResults() {
  const all = [...results.values()].map((item) => item.result);
  const total = all.reduce((sum, item) => sum + item.detected_teeth, 0);
  const caries = all.reduce((sum, item) => sum + item.decayed_teeth, 0);
  const confidence = all.length ? all.reduce((sum, item) => sum + item.ai_confidence, 0) / all.length : 0;
  const score = all.length ? all.reduce((sum, item) => sum + item.overall_score, 0) / all.length : 0;
  const viewComplexities = positions
    .map((position) => results.get(position)?.result.occlusion_complexity)
    .filter(Boolean);
  const averageComplexity = viewComplexities.length
    ? viewComplexities.reduce((sum, item) => sum + item.score, 0) / viewComplexities.length
    : null;
  const averageGrade = averageComplexity === null ? "계산 불가"
    : averageComplexity < 25 ? "낮음"
    : averageComplexity < 50 ? "보통"
    : averageComplexity < 70 ? "높음" : "매우 높음";

  document.querySelector("#summaryGrid").innerHTML = [
    summaryCard("검출 치아", `${total}개`),
    summaryCard("충치 의심", `${caries}개`, "caries"),
    summaryCard("평균 건강 점수", `${score.toFixed(1)} / 10`),
    summaryCard("AI 신뢰도", `${confidence.toFixed(1)}%`),
    summaryCard("평균 교합 복잡도", averageComplexity === null ? "계산 불가" : `${averageComplexity.toFixed(1)} · ${averageGrade}`),
  ].join("");

  const tabs = document.querySelector("#resultTabs");
  tabs.innerHTML = positions.map((position, index) =>
    `<button class="tab-button ${index === 0 ? "active" : ""}" type="button" role="tab" data-tab="${position}">${labels[position]}</button>`
  ).join("");
  tabs.querySelectorAll("button").forEach((button) => button.addEventListener("click", () => selectTab(button.dataset.tab)));
  selectTab("front");
}

function summaryCard(label, value, className = "") {
  return `<div class="summary-card ${className}"><span>${label}</span><strong>${value}</strong></div>`;
}

function selectTab(position) {
  document.querySelectorAll(".tab-button").forEach((button) => button.classList.toggle("active", button.dataset.tab === position));
  const data = results.get(position);
  const result = data.result;
  const prep = result.preprocessing || {};
  const prepActions = (prep.actions || ["원본 유지"]).join(" · ");
  const qualityDelta = prep.selected_quality_score && prep.original_quality_score
    ? ((prep.selected_quality_score - prep.original_quality_score) * 100).toFixed(1)
    : "0.0";
  const warnings = (prep.warnings || []).map((warning) => `<span class="quality-warning">${warning}</span>`).join("");
  const complexity = result.occlusion_complexity;
  const complexityPanel = complexity ? `<div class="complexity-panel">
    <div class="complexity-score"><span>${labels[position]} 복잡도</span><strong>${complexity.score}</strong><small>/ 100 · ${complexity.grade}</small></div>
    <div class="complexity-components">
      <span>정렬 불규칙 <b>${complexity.components.alignment_irregularity}</b></span>
      <span>간격 편차 <b>${complexity.components.spacing_irregularity}</b></span>
      <span>인접 겹침 <b>${complexity.components.adjacent_overlap}</b></span>
      <span>좌우 비대칭 <b>${complexity.components.left_right_asymmetry}</b></span>
    </div>
    <p>신뢰도 ${complexity.reliability}% · ${complexity.disclaimer}</p>
  </div>` : "";
  const teeth = result.teeth.length
    ? result.teeth.map((tooth) => {
        const bad = tooth.status === "caries_suspected";
        return `<div class="tooth-row ${bad ? "bad" : ""}">
          <span class="tooth-index">#${tooth.index}</span>
          <div><strong>${bad ? "충치 의심" : "정상"}</strong><small>분할 신뢰도 ${(tooth.segmentation_score * 100).toFixed(1)}%</small></div>
          <div class="probability"><strong>${(tooth.caries_probability * 100).toFixed(1)}%</strong><span>caries probability</span></div>
        </div>`;
      }).join("")
    : `<div class="empty-teeth">검출된 치아가 없습니다.<br />밝고 선명한 사진으로 다시 시도해 주세요.</div>`;

  document.querySelector("#resultContent").innerHTML = `<div class="adaptation-strip">
    <div><span>자동 환경 정규화</span><strong>${prepActions}</strong></div>
    <div class="quality-score"><span>분할 품질 변화</span><strong>${Number(qualityDelta) >= 0 ? "+" : ""}${qualityDelta}</strong></div>
    ${warnings}
  </div>${complexityPanel}<div class="result-layout">
    <div class="segmentation-panel">
      <span class="image-label">${labels[position]} · SEGMENTATION RESULT</span>
      <img src="data:image/jpeg;base64,${data.result_image_base64}" alt="${labels[position]} 치아 segmentation 분석 결과" />
    </div>
    <div class="tooth-list">
      <div class="tooth-list-head"><h3>치아별 판정</h3><span>${result.detected_teeth}개 검출</span></div>
      ${teeth}
    </div>
  </div>`;
}

document.querySelector("#resetButton").addEventListener("click", () => {
  results.clear(); files.clear(); resultsSection.hidden = true;
  positions.forEach((position) => {
    const card = document.querySelector(`[data-position="${position}"]`);
    card.querySelector("input").value = "";
    card.querySelector(".dropzone").hidden = false;
    card.querySelector(".preview-wrap").hidden = true;
  });
  updateSelection();
  window.scrollTo({ top: 0, behavior: "smooth" });
});

function showError(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(showError.timer);
  showError.timer = setTimeout(() => { toast.hidden = true; }, 5500);
}

checkServer();
