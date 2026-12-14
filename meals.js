(() => {
  "use strict";

  const WEEKDAYS_KO = ["일", "월", "화", "수", "목", "금", "토"];

  const MEAL_SLOTS = [
    { key: "breakfast", label: "아침", icon: "🌅", defaultHours: "07:30~09:00" },
    { key: "lunch", label: "점심", icon: "☀️", defaultHours: "11:30~13:30" },
    { key: "dinner", label: "저녁", icon: "🌙", defaultHours: "17:00~19:30" },
  ];

  const state = {
    source: "dorm", // "dorm" | "campus"
    data: null,
    todayStr: "",
    selectedDate: "",
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function nowKstDate() {
    const now = new Date();
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
    return new Date(utcMs + 9 * 3600000);
  }

  function todayKstYmd() {
    const d = nowKstDate();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function formatKoreanFullDate(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd || "";
    const [y, m, d] = ymd.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return `${y}년 ${m}월 ${d}일 (${WEEKDAYS_KO[dt.getDay()]})`;
  }

  function getActiveMealSlotKey() {
    const d = nowKstDate();
    const mins = d.getHours() * 60 + d.getMinutes();
    if (mins < 9 * 60 + 30) return "breakfast";
    if (mins < 14 * 60) return "lunch";
    if (mins < 20 * 60) return "dinner";
    return "";
  }

  function renderSourceTabs() {
    document.querySelectorAll("[data-meal-source]").forEach((btn) => {
      const isActive = btn.dataset.mealSource === state.source;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-selected", isActive ? "true" : "false");
    });
    $("dormMealsView").classList.toggle("hidden", state.source !== "dorm");
    $("campusMealsView").classList.toggle("hidden", state.source !== "campus");
  }

  function renderDayTabs() {
    const dorm = state.data?.dorm;
    const dates = Array.isArray(dorm?.week_dates) ? dorm.week_dates : [];
    const container = $("mealsDayTabs");

    if (dates.length === 0) {
      container.innerHTML = "";
      $("btnMealToday").classList.add("hidden");
      return;
    }

    const hasToday = dates.includes(state.todayStr);
    $("btnMealToday").classList.toggle("hidden", !hasToday || state.selectedDate === state.todayStr);

    container.innerHTML = dates
      .map((dt) => {
        const dayObj = dorm.days?.[dt];
        const parts = dt.split("-");
        const dayNum = Number(parts[2] || 0);
        const weekday = dayObj?.weekday || "";
        const isToday = dt === state.todayStr;
        const isActive = dt === state.selectedDate;
        return `
          <button
            type="button"
            class="meal-day-tab ${isActive ? "active" : ""} ${isToday ? "is-today" : ""}"
            role="tab"
            aria-selected="${isActive ? "true" : "false"}"
            data-meal-date="${escapeHtml(dt)}"
          >
            <span class="meal-day-weekday">${escapeHtml(weekday)}</span>
            <span class="meal-day-num">${dayNum}</span>
            ${isToday ? '<span class="meal-today-dot" aria-label="오늘">오늘</span>' : ""}
          </button>
        `;
      })
      .join("");
  }

  function renderMealsGrid() {
    const dorm = state.data?.dorm;
    const grid = $("mealsGrid");

    if (!dorm || !dorm.days) {
      grid.innerHTML = `<div class="empty-state">등록된 기숙사 식단 데이터가 없습니다.</div>`;
      return;
    }

    const dayData = dorm.days[state.selectedDate];
    const isToday = state.selectedDate === state.todayStr;
    const activeSlot = isToday ? getActiveMealSlotKey() : "";

    $("mealsSelectedDateLabel").textContent =
      formatKoreanFullDate(state.selectedDate) + (isToday ? " · 오늘" : "");

    if (!dayData) {
      grid.innerHTML = `
        <div class="empty-state">
          선택한 날짜(${escapeHtml(state.selectedDate)})의 식단 정보가 아직 등록되지 않았습니다.<br />
          상단 <strong>원본 식단표 ↗</strong>에서 확인해 주세요.
        </div>
      `;
      return;
    }

    const hours = dorm.hours || {};

    grid.innerHTML = MEAL_SLOTS.map((slot) => {
      const meal = dayData[slot.key] || { badges: [], courses: [], extras: [] };
      const courses = Array.isArray(meal.courses) ? meal.courses : [];
      const extras = Array.isArray(meal.extras) ? meal.extras : [];
      const badges = Array.isArray(meal.badges) ? meal.badges : [];
      const isCurrent = slot.key === activeSlot;

      const isWeekend = dayData.weekday === "토" || dayData.weekday === "일";
      let timeText = hours[slot.key] || slot.defaultHours;
      if (slot.key === "dinner") {
        timeText = isWeekend ? "17:30~19:00" : "17:00~19:30";
      }

      const badgesHtml = badges
        .map((b) => `<span class="meal-special-badge">${escapeHtml(b)}</span>`)
        .join("");

      const coursesHtml =
        courses.length > 0
          ? courses
              .map(
                (c) => `
                <div class="meal-course-block">
                  <div class="meal-course-head">
                    <span class="meal-course-name">${escapeHtml(c.name || "메뉴")}</span>
                    ${c.calories ? `<span class="meal-course-kcal">${escapeHtml(c.calories)}</span>` : ""}
                  </div>
                  <ul class="meal-item-list">
                    ${(c.items || []).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
                  </ul>
                </div>
              `
              )
              .join("")
          : `<div class="meal-empty-slot">등록된 식단이 없습니다.</div>`;

      const extrasHtml =
        extras.length > 0
          ? `
            <div class="meal-extras-box">
              <span class="meal-extras-label">공통 · 추가</span>
              <div class="meal-extras-chips">
                ${extras.map((ex) => `<span class="meal-extra-chip">${escapeHtml(ex)}</span>`).join("")}
              </div>
            </div>
          `
          : "";

      return `
        <article class="card meal-card ${isCurrent ? "is-current-meal" : ""}">
          <div class="meal-card-header">
            <div class="meal-card-title-wrap">
              <span class="meal-icon" aria-hidden="true">${slot.icon}</span>
              <div>
                <div class="meal-title-row">
                  <h2 class="meal-card-title">${slot.label}</h2>
                  ${isCurrent ? '<span class="meal-now-badge">이번 식사</span>' : ""}
                  ${badgesHtml}
                </div>
                <span class="meal-card-hours">${escapeHtml(timeText)}</span>
              </div>
            </div>
          </div>
          <div class="meal-card-body">
            ${coursesHtml}
            ${extrasHtml}
          </div>
        </article>
      `;
    }).join("");
  }

  function renderAll() {
    renderSourceTabs();
    renderDayTabs();
    renderMealsGrid();
    if (state.data?.updated_at) {
      $("mealsUpdatedText").textContent = `최근 갱신: ${state.data.updated_at.slice(0, 16).replace(/-/g, ".")} (KST)`;
    }
    if (state.data?.dorm?.source_url) {
      $("mealSourceLink").href = state.data.dorm.source_url;
    }
  }

  function bindEvents() {
    document.querySelectorAll("[data-meal-source]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.source = btn.dataset.mealSource;
        renderSourceTabs();
      });
    });

    $("btnSwitchBackToDorm").addEventListener("click", () => {
      state.source = "dorm";
      renderSourceTabs();
    });

    $("mealsDayTabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-meal-date]");
      if (!btn) return;
      state.selectedDate = btn.dataset.mealDate;
      renderDayTabs();
      renderMealsGrid();
    });

    $("btnMealToday").addEventListener("click", () => {
      if (state.data?.dorm?.week_dates?.includes(state.todayStr)) {
        state.selectedDate = state.todayStr;
        renderDayTabs();
        renderMealsGrid();
      }
    });
  }

  async function init() {
    state.todayStr = todayKstYmd();
    bindEvents();

    try {
      const res = await fetch(`./meals-data.json?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) {
        throw new Error("식단 데이터(meals-data.json)를 불러오지 못했습니다.");
      }
      state.data = await res.json();
      const weekDates = state.data?.dorm?.week_dates || [];
      if (weekDates.includes(state.todayStr)) {
        state.selectedDate = state.todayStr;
      } else if (weekDates.length > 0) {
        state.selectedDate = weekDates[0];
      } else {
        state.selectedDate = state.todayStr;
      }
      renderAll();
    } catch (err) {
      $("mealsSelectedDateLabel").textContent = formatKoreanFullDate(state.todayStr);
      $("mealsGrid").innerHTML = `
        <div class="empty-state">
          식단 정보를 불러오지 못했습니다: ${escapeHtml(err.message)}<br />
          상단 <strong>원본 식단표 ↗</strong>에서 바로 확인하실 수 있습니다.
        </div>
      `;
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
