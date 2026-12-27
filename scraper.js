import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';

const SEED_URL = 'https://www.wattano.ac.th/';
const NEWS_SEED_URL = 'https://www.wattano.ac.th/news?type=news';
const NEWS_TARGET_TYPE = 'news';
const ALLOWED_HOSTS = new Set(['wattano.ac.th', 'www.wattano.ac.th']);

const CONCURRENCY = 3;
const REQUEST_DELAY_MS = 300;
const TIMEOUT_MS = 15_000;
const MAX_DURATION_MS = 47 * 60 * 1000; // หยุดดึงก่อนชน timeout 50 นาทีของ GitHub Actions
const MAX_REDIRECTS = 10;
const ID_LENGTH = 16;

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ACCEPT_LANGUAGE = 'th-TH,th;q=0.9,en;q=0.8';

const OUTPUT_DIR = path.resolve(process.cwd(), 'dist');
const API_DIR = path.join(OUTPUT_DIR, 'api');
const PAGES_DIR = path.join(API_DIR, 'pages');
const NEWS_FILE = path.join(API_DIR, 'news.json');

const FILE_EXTENSIONS = new Set([
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.csv', '.tsv', '.txt', '.rtf', '.odt', '.ods', '.odp', '.epub',
  '.zip', '.rar', '.7z', '.tar', '.gz',
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg', '.ico', '.tiff', '.avif',
  '.mp3', '.wav', '.ogg', '.m4a',
  '.mp4', '.avi', '.mov', '.wmv', '.mkv', '.webm',
  '.apk', '.exe', '.dmg', '.iso',
]);

const IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.avif', '.tiff',
]);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const DETAIL_ID_PARAMS = new Set([
  'id', 'news_id', 'newsid', 'nid', 'article_id', 'articleid',
  'post_id', 'postid', 'item', 'item_id', 'detail', 'slug', 'view', 'pid',
]);

// คำค้นสำหรับหมวด "ข่าวกิจกรรม" (ใช้เสริมเมื่อพบการ์ด/หน้าเพิ่มเติมจากจุดอื่นของเว็บ)
const ACTIVITY_SECTION_KEYWORDS = [
  'ข่าวกิจกรรม', 'ภาพกิจกรรม', 'ประมวลภาพกิจกรรม', 'ประมวลภาพ',
  'กิจกรรมโรงเรียน', 'กิจกรรมนักเรียน', 'กิจกรรมเด่น', 'กิจกรรม',
  'activity news', 'school activity', 'activities', 'photo gallery',
];

const ACTIVITY_DIRECT_KEYWORDS = [
  'ข่าวกิจกรรม', 'ภาพกิจกรรม', 'ประมวลภาพกิจกรรม', 'ประมวลภาพ',
  'กิจกรรมโรงเรียน', 'กิจกรรมนักเรียน', 'กิจกรรมเด่น', 'กิจกรรม',
  'activity', 'activities', 'photo-gallery', 'photogallery', 'gallery',
  'event', 'events',
];

const ACTIVITY_DETAIL_KEYWORDS = [
  'พิธี', 'อบรม', 'สัมมนา', 'ทัศนศึกษา', 'เข้าค่าย', 'ค่าย', 'แข่งขัน',
  'กีฬาสี', 'กีฬาภายใน', 'ไหว้ครู', 'ปัจฉิม', 'ปฐมนิเทศ', 'เปิดบ้าน',
  'open house', 'จิตอาสา', 'ทำบุญ', 'มอบเกียรติบัตร', 'มอบรางวัล',
  'คว้ารางวัล', 'แสดงความยินดี', 'ลงพื้นที่', 'ศึกษาดูงาน', 'ประชุมผู้ปกครอง',
  'วันครู', 'วันแม่', 'วันพ่อ', 'วันเด็ก', 'ลอยกระทง', 'สงกรานต์',
  'ถวายพระพร', 'นิทรรศการ', 'ต้อนรับ',
  'ceremony', 'workshop', 'seminar', 'camp', 'competition', 'contest', 'award',
];

const NON_ACTIVITY_EXCLUDE_KEYWORDS = [
  'จัดซื้อจัดจ้าง', 'ประกวดราคา', 'สอบราคา', 'ราคากลาง', 'e-bidding', 'ebidding',
  'e-gp', 'ประกาศผลการจัดซื้อ', 'รับสมัครครู', 'รับสมัครบุคลากร', 'สมัครงาน',
  'ตารางสอบ', 'ตารางเรียน', 'ผลสอบ', 'ผลการเรียน', 'ดาวน์โหลดแบบฟอร์ม',
  'ระเบียบ', 'ข้อบังคับ', 'นโยบายความเป็นส่วนตัว', 'privacy-policy', 'privacy policy',
  'sitemap', 'ติดต่อเรา', 'contact', 'เกี่ยวกับเรา', 'ประวัติโรงเรียน',
  'โครงสร้างการบริหาร', 'วิสัยทัศน์', 'ข้อมูลพื้นฐาน', 'เข้าสู่ระบบ',
  'login', 'register', 'procurement', 'tender', 'bidding',
];

const NON_ACTIVITY_SECTION_HEADINGS = [
  'ข่าวประชาสัมพันธ์', 'ข่าวจัดซื้อจัดจ้าง', 'จัดซื้อจัดจ้าง',
  'ข่าวรับสมัคร', 'ข่าวรับสมัครงาน', 'ประกาศโรงเรียน', 'จดหมายข่าว',
  'ดาวน์โหลดแบบฟอร์ม', 'เอกสารเผยแพร่', 'ลิงก์ที่เกี่ยวข้อง',
  'เมนูหลัก', 'ติดต่อเรา', 'หน่วยงานที่เกี่ยวข้อง',
];

const GENERIC_LINK_TEXTS = new Set([
  'ดูทั้งหมด', 'อ่านทั้งหมด', 'ข่าวทั้งหมด', 'ดูเพิ่มเติม', 'อ่านเพิ่มเติม',
  'อ่านต่อ', 'เพิ่มเติม', 'ดูรายละเอียด', 'รายละเอียด', 'รายละเอียดเพิ่มเติม',
  'คลิกที่นี่', 'คลิก', 'ทั้งหมด',
  'view all', 'see all', 'read more', 'more', 'all news',
  'view detail', 'view details', 'detail', 'details', 'read',
  'next', 'prev', 'previous', 'ก่อนหน้า', 'ถัดไป', 'ย้อนกลับ',
]);

const VIEW_ALL_TEXTS = new Set([
  'ดูทั้งหมด', 'อ่านทั้งหมด', 'ข่าวทั้งหมด', 'ทั้งหมด',
  'ดูเพิ่มเติมทั้งหมด', 'view all', 'see all', 'all news',
]);

const THAI_MONTHS = {
  'มกราคม': 1, 'ม.ค.': 1, 'ม.ค': 1,
  'กุมภาพันธ์': 2, 'ก.พ.': 2, 'ก.พ': 2,
  'มีนาคม': 3, 'มี.ค.': 3, 'มี.ค': 3,
  'เมษายน': 4, 'เม.ย.': 4, 'เม.ย': 4,
  'พฤษภาคม': 5, 'พ.ค.': 5, 'พ.ค': 5,
  'มิถุนายน': 6, 'มิ.ย.': 6, 'มิ.ย': 6,
  'กรกฎาคม': 7, 'ก.ค.': 7, 'ก.ค': 7,
  'สิงหาคม': 8, 'ส.ค.': 8, 'ส.ค': 8,
  'กันยายน': 9, 'ก.ย.': 9, 'ก.ย': 9,
  'ตุลาคม': 10, 'ต.ค.': 10, 'ต.ค': 10,
  'พฤศจิกายน': 11, 'พ.ย.': 11, 'พ.ย': 11,
  'ธันวาคม': 12, 'ธ.ค.': 12, 'ธ.ค': 12,
};

const EN_MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
  apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

const THAI_DIGIT_MAP = {
  '๐': '0', '๑': '1', '๒': '2', '๓': '3', '๔': '4',
  '๕': '5', '๖': '6', '๗': '7', '๘': '8', '๙': '9',
};

const UI_IMAGE_PATTERN =
  /(favicon|sprite|spacer|blank\.|pixel\.|1x1|loading|spinner|placeholder|gravatar|s\.w\.org\/images\/core\/emoji|\/emojis?\/|\/icons?\/|lazy-load|btn[-_]|button[-_]|social[-_])/i;
const LOGO_IMAGE_PATTERN = /(^|[\/_\-.])logo([\/_\-.]|$)/i;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pad2 = (n) => String(n).padStart(2, '0');
const toArabicDigits = (str) => str.replace(/[๐-๙]/g, (ch) => THAI_DIGIT_MAP[ch] ?? ch);

function safeDecode(str) {
  if (!str || typeof str !== 'string') return '';
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function containsKeyword(text, keyword) {
  if (!text || !keyword) return false;
  if (/^[a-z0-9\s_-]+$/i.test(keyword)) {
    const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(keyword)}(?:$|[^a-z0-9])`, 'i');
    return re.test(text);
  }
  return text.toLowerCase().includes(keyword.toLowerCase());
}

function matchFirstKeyword(text, keywords) {
  for (const kw of keywords) {
    if (containsKeyword(text, kw)) return kw;
  }
  return null;
}

function isAllowedHost(urlStr) {
  try {
    const u = new URL(urlStr);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      ALLOWED_HOSTS.has(u.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

function normalizeUrl(rawUrl, baseUrl = undefined) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  try {
    const u = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

    u.hostname = u.hostname.toLowerCase();
    u.hash = '';

    if (u.pathname.length > 1) {
      u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    }

    const params = Array.from(u.searchParams.entries());
    if (params.length > 0) {
      params.sort((a, b) =>
        a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])
      );
      const sorted = new URLSearchParams();
      for (const [key, value] of params) sorted.append(key, value);
      u.search = sorted.toString();
    }

    return u.toString();
  } catch {
    return null;
  }
}

function hasDetailIdParam(searchParams) {
  for (const [key, value] of searchParams.entries()) {
    if (DETAIL_ID_PARAMS.has(key.toLowerCase()) && value.trim() !== '') {
      return true;
    }
  }
  return false;
}

// ตรวจว่าเป็นหน้ารวมข่าว /news?type=news (รวมหน้าแบ่งหน้า ?page=2&type=news แต่ไม่รวมหน้าอ่านข่าวรายชิ้น)
function isTargetNewsListingUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (!isAllowedHost(urlStr)) return false;
    const p = safeDecode(u.pathname).toLowerCase().replace(/\/+$/, '') || '/';
    const isNewsBasePath =
      p === '/news' || p === '/news.php' || /^\/news\/page\/\d+$/i.test(p);
    if (!isNewsBasePath) return false;
    if (hasDetailIdParam(u.searchParams)) return false;
    const typeVal = (u.searchParams.get('type') || '').trim().toLowerCase();
    return typeVal === NEWS_TARGET_TYPE;
  } catch {
    return false;
  }
}

// ตรวจว่าเป็นหน้าแท็บ/ตัวกรองของ /news ที่ไม่ใช่หน้าอ่านข่าว (เช่น ?type=announce)
function isNewsListingOrTabUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (!isAllowedHost(urlStr)) return false;
    const p = safeDecode(u.pathname).toLowerCase().replace(/\/+$/, '') || '/';
    const isNewsBasePath =
      p === '/news' || p === '/news.php' || /^\/news\/page\/\d+$/i.test(p);
    if (!isNewsBasePath) return false;
    return !hasDetailIdParam(u.searchParams);
  } catch {
    return false;
  }
}

// ตรวจว่าเป็น URL หน้าอ่านรายละเอียดข่าว (รองรับทั้ง /news/123, /news/detail/123 และ /news?type=news&id=123)
function isNewsDetailUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (!isAllowedHost(urlStr)) return false;
    const p = safeDecode(u.pathname).toLowerCase().replace(/\/+$/, '') || '/';
    if (p === '/news' || p === '/news.php') {
      return hasDetailIdParam(u.searchParams);
    }
    if (/^\/news[-_]detail(?:\.php)?(?:\/|$)/i.test(p)) {
      return true;
    }
    if (/^\/news\/(?!page\/\d+$|category(?:\/|$)|tag(?:s)?(?:\/|$)|archive(?:s)?(?:\/|$)).+/i.test(p)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isFileUrl(urlStr) {
  try {
    const ext = path.posix.extname(new URL(urlStr).pathname).toLowerCase();
    return FILE_EXTENSIONS.has(ext);
  } catch {
    return false;
  }
}

function isImageUrl(urlStr) {
  try {
    const ext = path.posix.extname(new URL(urlStr).pathname).toLowerCase();
    return IMAGE_EXTENSIONS.has(ext);
  } catch {
    return false;
  }
}

function isUsableImageSrc(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const lower = raw.trim().toLowerCase();
  return Boolean(
    lower &&
    lower !== '#' &&
    !lower.startsWith('data:') &&
    !lower.startsWith('blob:') &&
    !lower.startsWith('about:') &&
    !lower.startsWith('javascript:')
  );
}

function parseSrcset(rawSrcset, baseUrl) {
  if (!rawSrcset || typeof rawSrcset !== 'string') return { bestUrl: null, urls: [] };

  const tokens = [];
  for (const part of rawSrcset.split(/(?<=\d[wx]),\s*|\s*,\s+/i)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (
      tokens.length > 0 &&
      !/^(https?:\/\/|\/\/|\/|\.\.?\/|[a-z0-9_-]+\/)/i.test(trimmed) &&
      !/\s+\d+(?:\.\d+)?[wx]$/i.test(tokens[tokens.length - 1])
    ) {
      tokens[tokens.length - 1] += `, ${trimmed}`;
    } else {
      tokens.push(trimmed);
    }
  }

  const candidates = [];
  for (const token of tokens) {
    const m = token.match(/^(\S+)(?:\s+(\d+(?:\.\d+)?)(w|x))?$/i);
    if (!m || !isUsableImageSrc(m[1])) continue;
    const url = normalizeUrl(m[1], baseUrl);
    if (!url) continue;
    const score =
      m[2] && m[3]
        ? m[3].toLowerCase() === 'w'
          ? parseFloat(m[2])
          : parseFloat(m[2]) * 1000
        : 1;
    candidates.push({ url, score });
  }

  if (candidates.length === 0) return { bestUrl: null, urls: [] };
  candidates.sort((a, b) => b.score - a.score);
  return {
    bestUrl: candidates[0].url,
    urls: Array.from(new Set(candidates.map((c) => c.url))),
  };
}

function extractBgImageUrls(styleAttr, baseUrl) {
  if (!styleAttr || !/background/i.test(styleAttr) || !/url\(/i.test(styleAttr)) {
    return [];
  }
  const urls = [];
  const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
  let match;
  while ((match = re.exec(styleAttr)) !== null) {
    const raw = match[2]?.trim();
    if (!isUsableImageSrc(raw)) continue;
    const url = normalizeUrl(raw, baseUrl);
    if (url && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

function extractBestImgFromEl($el, $, baseUrl) {
  const attrOrder = [
    'data-full-src', 'data-large_image', 'data-original',
    'data-lazy-src', 'data-src', 'data-src-retina', 'data-url', 'data-thumb',
  ];

  for (const attr of attrOrder) {
    const val = $el.attr(attr);
    if (isUsableImageSrc(val)) {
      const url = normalizeUrl(val, baseUrl);
      if (url) return url;
    }
  }

  const $picture = $el.closest('picture');
  if ($picture.length > 0) {
    let picBest = null;
    $picture.find('source').each((_, srcEl) => {
      if (picBest) return;
      const ss = $(srcEl).attr('data-srcset') || $(srcEl).attr('srcset');
      const parsed = parseSrcset(ss, baseUrl);
      if (parsed.bestUrl) picBest = parsed.bestUrl;
    });
    if (picBest) return picBest;
  }

  const srcsetParsed = parseSrcset(
    $el.attr('data-lazy-srcset') || $el.attr('data-srcset') || $el.attr('srcset'),
    baseUrl
  );
  if (srcsetParsed.bestUrl) return srcsetParsed.bestUrl;

  const src = $el.attr('src');
  return isUsableImageSrc(src) ? normalizeUrl(src, baseUrl) : null;
}

function isLikelyUiOrLogoImage(urlStr, alt = '', className = '', widthAttr = null, heightAttr = null) {
  if (!urlStr) return true;
  const parsePx = (v) => {
    if (!v || String(v).includes('%')) return null;
    const n = parseInt(String(v), 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const w = parsePx(widthAttr);
  const h = parsePx(heightAttr);
  if ((w !== null && w <= 60) || (h !== null && h <= 60)) return true;

  let decodedPath = urlStr;
  try {
    const u = new URL(urlStr);
    const ext = path.posix.extname(u.pathname).toLowerCase();
    if (ext === '.svg' || ext === '.ico') return true;
    decodedPath = safeDecode(`${u.hostname}${u.pathname}${u.search}`);
  } catch {
    decodedPath = safeDecode(urlStr);
  }

  if (UI_IMAGE_PATTERN.test(decodedPath) || LOGO_IMAGE_PATTERN.test(decodedPath)) return true;
  if (/(^|\s)(logo|favicon|site-logo|brand-logo|avatar|emoji)(\s|$)/i.test(className || '')) {
    return true;
  }
  return /^(logo|โลโก้|favicon|icon)$/i.test((alt || '').trim());
}

function getFileInfo(urlStr) {
  try {
    const u = new URL(urlStr);
    return {
      filename: safeDecode(path.posix.basename(u.pathname)),
      extension: path.posix.extname(u.pathname).toLowerCase(),
    };
  } catch {
    return { filename: '', extension: '' };
  }
}

function createPageId(finalUrl) {
  return crypto.createHash('sha256').update(finalUrl).digest('hex').slice(0, ID_LENGTH);
}

function formatValidDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function parseDateFromText(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const text = toArabicDigits(rawText).replace(/\s+/g, ' ').trim();
  if (!text) return null;

  const isoMatch = text.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]\d{1,2}:\d{2})?/);
  if (isoMatch) {
    let year = parseInt(isoMatch[1], 10);
    if (year >= 2400) year -= 543;
    const iso = formatValidDate(year, parseInt(isoMatch[2], 10), parseInt(isoMatch[3], 10));
    if (iso) return { dateText: isoMatch[0].trim(), publishedAt: iso };
  }

  const thMatch = text.match(
    /(\d{1,2})\s*(มกราคม|กุมภาพันธ์|มีนาคม|เมษายน|พฤษภาคม|มิถุนายน|กรกฎาคม|สิงหาคม|กันยายน|ตุลาคม|พฤศจิกายน|ธันวาคม|ม\.ค\.?|ก\.พ\.?|มี\.ค\.?|เม\.ย\.?|พ\.ค\.?|มิ\.ย\.?|ก\.ค\.?|ส\.ค\.?|ก\.ย\.?|ต\.ค\.?|พ\.ย\.?|ธ\.ค\.?)\s*(?:พ\.ศ\.?\s*)?(\d{2,4})/
  );
  if (thMatch) {
    let year = parseInt(thMatch[3], 10);
    if (thMatch[3].length === 2) year = 2500 + year - 543;
    else if (year >= 2400) year -= 543;
    const iso = formatValidDate(year, THAI_MONTHS[thMatch[2]], parseInt(thMatch[1], 10));
    if (iso) return { dateText: thMatch[0].trim(), publishedAt: iso };
  }

  const en1 = text.match(
    /\b(\d{1,2})\s+(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\.?\s+(\d{4})\b/i
  );
  if (en1) {
    let year = parseInt(en1[3], 10);
    if (year >= 2400) year -= 543;
    const iso = formatValidDate(year, EN_MONTHS[en1[2].toLowerCase()], parseInt(en1[1], 10));
    if (iso) return { dateText: en1[0].trim(), publishedAt: iso };
  }

  const en2 = text.match(
    /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\.?\s+(\d{1,2}),?\s+(\d{4})\b/i
  );
  if (en2) {
    let year = parseInt(en2[3], 10);
    if (year >= 2400) year -= 543;
    const iso = formatValidDate(year, EN_MONTHS[en2[1].toLowerCase()], parseInt(en2[2], 10));
    if (iso) return { dateText: en2[0].trim(), publishedAt: iso };
  }

  const numMatch = text.match(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})\b/);
  if (numMatch) {
    let year = parseInt(numMatch[3], 10);
    if (year >= 2400) year -= 543;
    const iso = formatValidDate(year, parseInt(numMatch[2], 10), parseInt(numMatch[1], 10));
    if (iso) return { dateText: numMatch[0].trim(), publishedAt: iso };
  }

  return null;
}

function findDateInJsonLd(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findDateInJsonLd(item);
      if (found) return found;
    }
    return null;
  }
  for (const key of ['datePublished', 'startDate', 'dateCreated']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) {
      const parsed = parseDateFromText(obj[key]);
      if (parsed) return parsed;
    }
  }
  return obj['@graph'] ? findDateInJsonLd(obj['@graph']) : null;
}

function hasArticleJsonLd(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (Array.isArray(obj)) return obj.some((item) => hasArticleJsonLd(item));
  const types = Array.isArray(obj['@type']) ? obj['@type'] : [obj['@type']];
  if (types.some((t) => typeof t === 'string' && /(article|newsarticle|blogposting|event)/i.test(t))) {
    return true;
  }
  return obj['@graph'] ? hasArticleJsonLd(obj['@graph']) : false;
}

async function fetchHtmlWithRedirects(startUrl) {
  let currentUrl = startUrl;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      const res = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': ACCEPT_LANGUAGE,
        },
      });

      if (REDIRECT_STATUSES.has(res.status)) {
        const location = res.headers.get('location');
        res.body?.cancel().catch(() => {});
        if (!location || redirects === MAX_REDIRECTS) return null;

        const nextUrl = normalizeUrl(location, currentUrl);
        if (!nextUrl || !isAllowedHost(nextUrl) || isFileUrl(nextUrl)) return null;
        currentUrl = nextUrl;
        continue;
      }

      if (res.status < 200 || res.status >= 300) {
        res.body?.cancel().catch(() => {});
        return null;
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
        res.body?.cancel().catch(() => {});
        return null;
      }

      const charsetMatch = contentType.match(/charset=([^;\s"']+)/i);
      const charset = charsetMatch ? charsetMatch[1].toLowerCase() : 'utf-8';
      const buffer = await res.arrayBuffer();

      let html;
      try {
        html = new TextDecoder(charset).decode(buffer);
      } catch {
        html = new TextDecod
