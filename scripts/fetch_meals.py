#!/usr/bin/env python3
"""
충남대학교 학생생활관(긱식) 주간 식단 자동 수집 스크립트
Zero-dependency Python 3 script for local use and GitHub Actions.
"""

from __future__ import annotations

import html
import json
import re
import ssl
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent.parent
OUT_PATH = BASE_DIR / "meals-data.json"

DORM_URL = "https://dorm.cnu.ac.kr/html/kr/sub04/sub04_040301.html"
CAMPUS_BASE_URL = (
    "https://mobileadmin.cnu.ac.kr/food/index.jsp"
    "?searchYmd={ymd_dot}&searchLang=OCL04.10&searchView=cafeteria"
    "&searchCafeteria=OCL03.02&Language_gb=OCL04.10"
)
CAMPUS_TARGET_BUILDING = "생활과학대학"
KST = timezone(timedelta(hours=9))
USER_AGENT = "Mozilla/5.0 (compatible; CNUVet4MealBot/1.0)"

WEEKDAYS_KO = ("월", "화", "수", "목", "금", "토", "일")

COURSE_HEADER_RE = re.compile(
    r"^(메인\s*[A-Za-z0-9가-힣]+|한식|일품|양식|특식|분식|코너\s*[A-Za-z0-9]+)\s*(?:\(([^)]*kcal[^)]*)\))?\s*$",
    re.IGNORECASE,
)

ORIGIN_KEYWORDS_RE = re.compile(
    r"(국내산|외국산|수입산|원산지|중국산|미국산|호주산|브라질산|독일산|칠레산|노르웨이산|러시아산|"
    r"베트남산|스페인산|캐나다산|태국산|뉴질랜드산|인도산|일본산|폴란드산|네덜란드산|아르헨티나산|"
    r"페루산|필리핀산|에콰도르산|인도네시아산|말레이시아산|프랑스산|이탈리아산|덴마크산|멕시코산|"
    r"돈육\s*:|계육\s*:|우육\s*:|쌀\s*:|배추\s*:|고추분\s*:|두부|콩\s*:)"
)

HANGUL_RE = re.compile(r"[가-힣]")
LATIN_RE = re.compile(r"[A-Za-z]")


def fetch_html(url: str, timeout: int = 15) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "ko-KR,ko;q=0.9",
        },
    )
    ctx = ssl.create_default_context()
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            raw = resp.read()
    except ssl.SSLError:
        # Fallback if intermediate cert chain is missing on some Linux runners
        ctx_unverified = ssl._create_unverified_context()
        with urllib.request.urlopen(req, timeout=timeout, context=ctx_unverified) as resp:
            raw = resp.read()
    return raw.decode("utf-8", errors="replace")


def clean_menu_line(line: str) -> str:
    """Remove origin info, allergy numbers, and noisy markers while preserving dish names."""
    s = html.unescape(line).replace("\xa0", " ").strip()
    if not s:
        return ""

    # Remove English meat-inclusion notes e.g. (chicken included), (pork included)
    s = re.sub(r"\([^)]*\bincluded\b[^)]*\)", "", s, flags=re.IGNORECASE).strip()
    if not s:
        return ""

    # Remove all square-bracketed origin annotations e.g. [쌀,흑미,현미:국내산], [돈육:국내산]
    s = re.sub(r"\[[^\]]*\]", "", s).strip()
    if not s:
        return ""

    # Remove parenthesized origin notes (e.g. (국내산), (배추:국내산))
    def _strip_origin_paren(match: re.Match[str]) -> str:
        inner = match.group(1)
        if ORIGIN_KEYWORDS_RE.search(inner):
            return ""
        # Also remove parenthesized allergy numbers like (1,2,5,6) or (1.2.5.6)
        if re.fullmatch(r"\s*(?:\d{1,2}\s*[.,]\s*)*\d{1,2}\s*", inner):
            return ""
        return match.group(0)

    s = re.sub(r"\(([^)]*)\)", _strip_origin_paren, s).strip()
    if not s:
        return ""

    # Drop standalone origin-only lines
    if ORIGIN_KEYWORDS_RE.search(s) and (":" in s or len(s) <= 24):
        if not re.search(r"(밥|국|탕|찌개|볶음|조림|무침|김치|샐러드|빵|스프|면|덮밥|돈까스|카츠|구이|튀김|전|우유)", s):
            return ""

    # Remove trailing allergy number lists: e.g. " 5,6,16,18", " 9,15", " 9", " 1.2.5.6"
    s = re.sub(r"[\s,]+(?:\d{1,2}\s*[.,]\s*)*\d{1,2}\s*$", "", s).strip()
    # Also remove allergy numbers attached after punctuation/closing parens
    s = re.sub(r"\s+(?:\d{1,2}[.,])+\d{1,2}\b", "", s).strip()

    # Clean decorative surrounding asterisks e.g. *우유(공통)* -> 우유(공통)
    if s.startswith("*") and s.endswith("*") and len(s) > 2:
        s = s.strip("*").strip()

    # Collapse multiple spaces
    s = re.sub(r"\s{2,}", " ", s).strip()
    return s


def parse_meal_cell(cell_html: str) -> dict[str, Any]:
    """Parse a single meal cell (아침/점심/저녁) into structured Korean courses and extras."""
    # Consume <br /> together with its immediately following newline so single breaks don't become blank lines
    normalized = cell_html.replace("\r\n", "\n").replace("\r", "\n")
    normalized = re.sub(r"<br\s*/?>\n?", "\n", normalized, flags=re.IGNORECASE)
    normalized = re.sub(r"<[^>]+>", "", normalized)
    raw_lines = [line.strip() for line in normalized.split("\n")]

    courses: list[dict[str, Any]] = []
    extras: list[str] = []
    badges: list[str] = []
    seen_courses: set[str] = set()
    current_course: dict[str, Any] | None = None
    saw_blank_after_course = False

    SPECIAL_TAGS = {"판매식", "이벤트특식", "선호메뉴", "특식"}

    for raw in raw_lines:
        if not raw:
            if current_course and current_course["items"]:
                saw_blank_after_course = True
            continue

        decoded = html.unescape(raw).replace("\xa0", " ").strip()
        if not decoded:
            continue

        # Check course header (e.g. "메인A(720kcal)", "메인C(754kcal)")
        hdr_match = COURSE_HEADER_RE.match(decoded)
        if hdr_match:
            course_name = re.sub(r"\s+", "", hdr_match.group(1))
            calories = (hdr_match.group(2) or "").strip()
            # Duplicate header signals the start of the English translation block -> stop!
            if course_name in seen_courses:
                break
            seen_courses.add(course_name)
            current_course = {
                "name": course_name,
                "calories": calories,
                "items": [],
            }
            courses.append(current_course)
            saw_blank_after_course = False
            continue

        # Skip English-only lines (no Hangul, contains Latin letters)
        if not HANGUL_RE.search(decoded) and LATIN_RE.search(decoded):
            continue

        cleaned = clean_menu_line(decoded)
        if not cleaned:
            continue

        if cleaned in SPECIAL_TAGS:
            if cleaned not in badges:
                badges.append(cleaned)
            continue

        is_common_extra = "공통" in cleaned or (saw_blank_after_course and current_course is not None)
        if is_common_extra:
            if cleaned not in extras:
                extras.append(cleaned)
        elif current_course is not None:
            current_course["items"].append(cleaned)
        else:
            current_course = {"name": "메뉴", "calories": "", "items": [cleaned]}
            courses.append(current_course)
            saw_blank_after_course = False

    courses = [c for c in courses if c["items"]]

    return {
        "badges": badges,
        "courses": courses,
        "extras": extras,
    }


def parse_day_table(page_html: str) -> dict[str, Any]:
    table_match = re.search(
        r"<table[^>]*diet_table[^>]*>([\s\S]*?)</table>",
        page_html,
        flags=re.IGNORECASE,
    )
    empty = {"courses": [], "extras": []}
    result: dict[str, Any] = {
        "breakfast": empty,
        "lunch": empty,
        "dinner": empty,
    }
    if not table_match:
        return result

    table_html = table_match.group(1)
    header_map = {
        "아침": "breakfast",
        "조식": "breakfast",
        "점심": "lunch",
        "중식": "lunch",
        "저녁": "dinner",
        "석식": "dinner",
    }
    cells = re.findall(
        r'<td[^>]*data-cell-header=["\']([^"\']+)["\'][^>]*>([\s\S]*?)</td>',
        table_html,
        flags=re.IGNORECASE,
    )
    for label, cell_html in cells:
        key = header_map.get(label.strip())
        if key:
            result[key] = parse_meal_cell(cell_html)
    return result


def extract_week_dates(page_html: str) -> list[str]:
    dates = re.findall(r'\?dt=(\d{4}-\d{2}-\d{2})', page_html)
    unique: list[str] = []
    for d in dates:
        if d not in unique:
            unique.append(d)
    return unique


def extract_hours(page_html: str) -> dict[str, str]:
    hours = {
        "breakfast": "07:30~09:00",
        "lunch": "11:30~13:30",
        "dinner": "17:00~19:30 (주말·공휴일 17:30~19:00)",
    }
    block_match = re.search(r'<ul[^>]*mealPlan-wrap[^>]*>([\s\S]*?)</ul>', page_html, re.I)
    if not block_match:
        return hours
    items = re.findall(
        r'<strong[^>]*class=["\']tit["\'][^>]*>(.*?)</strong>[\s\S]*?<span[^>]*class=["\']txt["\'][^>]*>(.*?)</span>',
        block_match.group(1),
        flags=re.IGNORECASE,
    )
    label_map = {"아침": "breakfast", "점심": "lunch", "저녁": "dinner"}
    for title, time_txt in items:
        key = label_map.get(title.strip())
        cleaned_time = html.unescape(time_txt).strip()
        if key and cleaned_time:
            if key == "dinner":
                hours[key] = f"{cleaned_time} (주말·공휴일 17:30~19:00)"
            else:
                hours[key] = cleaned_time
    return hours


# ==================== CAMPUS CAFETERIA (생활과학대학 중식) ====================


class _MenuTableParser(HTMLParser):
    """Minimal rowspan/colspan-aware HTML table parser for mobileadmin.cnu.ac.kr."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.in_target_table = False
        self.table_depth = 0
        self.in_row = False
        self.in_cell = False
        self.cell_tag = ""
        self.cell_rowspan = 1
        self.cell_colspan = 1
        self.cell_buf: list[str] = []
        self.current_row: list[dict[str, Any]] = []
        self.rows: list[list[dict[str, Any]]] = []
        self.done = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if self.done:
            return
        t = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}

        if t == "table":
            if not self.in_target_table and "menu-tbl" in attr_map.get("class", ""):
                self.in_target_table = True
                self.table_depth = 1
                return
            if self.in_target_table:
                self.table_depth += 1

        if not self.in_target_table:
            return

        if t == "tr" and self.table_depth == 1:
            self.in_row = True
            self.current_row = []
        elif t in ("th", "td") and self.in_row and self.table_depth == 1:
            self.in_cell = True
            self.cell_tag = t
            try:
                self.cell_rowspan = max(1, int(attr_map.get("rowspan") or "1"))
            except ValueError:
                self.cell_rowspan = 1
            try:
                self.cell_colspan = max(1, int(attr_map.get("colspan") or "1"))
            except ValueError:
                self.cell_colspan = 1
            self.cell_buf = []
        elif self.in_cell:
            # Preserve inner tags like <h3>, <p>, <br>, <li> for structured extraction
            attr_str = "".join(f' {k}="{v}"' for k, v in attr_map.items())
            self.cell_buf.append(f"<{t}{attr_str}>")

    def handle_endtag(self, tag: str) -> None:
        if self.done or not self.in_target_table:
            return
        t = tag.lower()
        if t == "table":
            self.table_depth -= 1
            if self.table_depth <= 0:
                self.in_target_table = False
                self.done = True
            return
        if t in ("th", "td") and self.in_cell and self.table_depth == 1:
            self.current_row.append(
                {
                    "tag": self.cell_tag,
                    "rowspan": self.cell_rowspan,
                    "colspan": self.cell_colspan,
                    "html": "".join(self.cell_buf).strip(),
                }
            )
            self.in_cell = False
            self.cell_buf = []
        elif t == "tr" and self.in_row and self.table_depth == 1:
            if self.current_row:
                self.rows.append(self.current_row)
            self.in_row = False
            self.current_row = []
        elif self.in_cell:
            self.cell_buf.append(f"</{t}>")

    def handle_data(self, data: str) -> None:
        if self.in_cell:
            self.cell_buf.append(data)

    def handle_entityref(self, name: str) -> None:
        if self.in_cell:
            self.cell_buf.append(f"&{name};")

    def handle_charref(self, name: str) -> None:
        if self.in_cell:
            self.cell_buf.append(f"&#{name};")


def _expand_table_grid(raw_rows: list[list[dict[str, Any]]]) -> list[list[dict[str, Any]]]:
    grid: list[list[dict[str, Any] | None]] = []
    for r_idx, row in enumerate(raw_rows):
        while len(grid) <= r_idx:
            grid.append([])
        c_idx = 0
        for cell in row:
            while c_idx < len(grid[r_idx]) and grid[r_idx][c_idx] is not None:
                c_idx += 1
            # Clamp extreme rowspans like rowspan="100" to remaining row count
            rs = min(cell["rowspan"], max(1, len(raw_rows) - r_idx))
            cs = cell["colspan"]
            for dr in range(rs):
                while len(grid) <= r_idx + dr:
                    grid.append([])
                target_row = grid[r_idx + dr]
                while len(target_row) < c_idx + cs:
                    target_row.append(None)
                for dc in range(cs):
                    target_row[c_idx + dc] = cell
            c_idx += cs
    return [[c if c is not None else {"tag": "td", "html": ""} for c in row] for row in grid]


def _strip_tags(fragment: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", fragment)).replace("\xa0", " ").strip()


def _format_campus_course_title(raw_title: str, audience: str) -> tuple[str, str]:
    """Split '정식(6000)' into ('정식', '6,000원') and tag non-student menus if needed."""
    cleaned = html.unescape(raw_title).strip()
    price = ""
    m = re.match(r"^(.*?)\s*\(\s*(\d{3,6})\s*원?\s*\)\s*$", cleaned)
    if m:
        name = m.group(1).strip() or "정식"
        price = f"{int(m.group(2)):,}원"
    else:
        name = cleaned or "정식"
    if audience and audience != "학생":
        name = f"{audience} · {name}"
    return name, price


def _parse_campus_cell_courses(cell_html: str, audience: str) -> list[dict[str, Any]]:
    plain = _strip_tags(cell_html)
    if not plain or "운영안함" in plain or "미운영" in plain or "등록된 식단이 없습니다" in plain:
        return []

    courses: list[dict[str, Any]] = []
    li_blocks = re.findall(r"<li[^>]*>([\s\S]*?)</li>", cell_html, flags=re.IGNORECASE)
    blocks = li_blocks if li_blocks else [cell_html]

    for block in blocks:
        title_match = re.search(r"<h3[^>]*>([\s\S]*?)</h3>", block, flags=re.IGNORECASE)
        raw_title = _strip_tags(title_match.group(1)) if title_match else "정식"
        course_name, price = _format_campus_course_title(raw_title, audience)

        p_match = re.search(r"<p[^>]*>([\s\S]*?)</p>", block, flags=re.IGNORECASE)
        body_html = p_match.group(1) if p_match else re.sub(r"<h3[^>]*>[\s\S]*?</h3>", "", block, flags=re.I)

        normalized = body_html.replace("\r\n", "\n").replace("\r", "\n")
        normalized = re.sub(r"<br\s*/?>\n?", "\n", normalized, flags=re.IGNORECASE)
        normalized = re.sub(r"<[^>]+>", "", normalized)

        items: list[str] = []
        for raw_line in normalized.split("\n"):
            cleaned = clean_menu_line(raw_line)
            if not cleaned or "운영안함" in cleaned:
                continue
            if not HANGUL_RE.search(cleaned) and LATIN_RE.search(cleaned):
                continue
            items.append(cleaned)

        if items:
            courses.append(
                {
                    "name": course_name,
                    "price": price,
                    "items": items,
                }
            )
    return courses


def parse_campus_life_science_lunch(page_html: str) -> dict[str, Any]:
    """Extract only 생활과학대학 중식 from mobileadmin.cnu.ac.kr/food/index.jsp."""
    parser = _MenuTableParser()
    parser.feed(page_html)
    if not parser.rows:
        return {"courses": [], "closed": True}

    grid = _expand_table_grid(parser.rows)
    if not grid:
        return {"courses": [], "closed": True}

    header_row = grid[0]
    target_col = -1
    for idx, cell in enumerate(header_row):
        if CAMPUS_TARGET_BUILDING in _strip_tags(cell["html"]):
            target_col = idx
            break
    if target_col < 0:
        return {"courses": [], "closed": True}

    courses: list[dict[str, Any]] = []
    for row in grid[1:]:
        if len(row) <= target_col:
            continue
        meal_type = _strip_tags(row[0]["html"])
        audience = _strip_tags(row[1]["html"]) if len(row) > 1 else ""
        if "중식" not in meal_type:
            continue
        cell_courses = _parse_campus_cell_courses(row[target_col]["html"], audience)
        courses.extend(cell_courses)

    return {
        "courses": courses,
        "closed": len(courses) == 0,
    }


def fetch_campus_week(week_dates: list[str]) -> dict[str, Any]:
    days: dict[str, Any] = {}
    for dt_str in week_dates:
        ymd_dot = dt_str.replace("-", ".")
        url = CAMPUS_BASE_URL.format(ymd_dot=ymd_dot)
        try:
            dt_obj = datetime.strptime(dt_str, "%Y-%m-%d")
            weekday_ko = WEEKDAYS_KO[dt_obj.weekday()]
        except ValueError:
            weekday_ko = ""
        try:
            page_html = fetch_html(url)
            lunch_data = parse_campus_life_science_lunch(page_html)
        except (urllib.error.URLError, TimeoutError, OSError):
            lunch_data = {"courses": [], "closed": True}
        days[dt_str] = {
            "date": dt_str,
            "weekday": weekday_ko,
            "source_url": url,
            "lunch": lunch_data,
        }

    default_dot = week_dates[0].replace("-", ".") if week_dates else datetime.now(KST).strftime("%Y.%m.%d")
    return {
        "name": "생활과학대학 (학식)",
        "meal_scope": "중식",
        "hours": {
            "lunch": "11:30~13:30 (평일 운영)",
        },
        "source_url": CAMPUS_BASE_URL.format(ymd_dot=default_dot),
        "week_dates": week_dates,
        "days": days,
    }


def build_meals_data() -> dict[str, Any]:
    now_kst = datetime.now(KST)
    today_str = now_kst.strftime("%Y-%m-%d")

    base_html = fetch_html(DORM_URL)
    week_dates = extract_week_dates(base_html)
    if not week_dates:
        monday = now_kst.date() - timedelta(days=now_kst.weekday())
        week_dates = [(monday + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(7)]

    hours = extract_hours(base_html)
    days: dict[str, Any] = {}

    for dt_str in week_dates:
        page_html = base_html if dt_str == today_str else fetch_html(f"{DORM_URL}?dt={dt_str}")
        try:
            dt_obj = datetime.strptime(dt_str, "%Y-%m-%d")
            weekday_ko = WEEKDAYS_KO[dt_obj.weekday()]
        except ValueError:
            weekday_ko = ""
        parsed = parse_day_table(page_html)
        days[dt_str] = {
            "date": dt_str,
            "weekday": weekday_ko,
            **parsed,
        }

    campus_data = fetch_campus_week(week_dates)

    return {
        "updated_at": now_kst.strftime("%Y-%m-%d %H:%M:%S"),
        "dorm": {
            "name": "충남대학교 학생생활관 (긱식)",
            "source_url": DORM_URL,
            "hours": hours,
            "week_dates": week_dates,
            "days": days,
        },
        "campus": campus_data,
    }


def main() -> int:
    try:
        data = build_meals_data()
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        print(f"Failed to fetch dorm meals: {exc}", file=sys.stderr)
        return 1

    OUT_PATH.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(
        f"Updated {OUT_PATH.name}: {len(data['dorm']['days'])} days "
        f"({data['dorm']['week_dates'][0]} ~ {data['dorm']['week_dates'][-1]})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
