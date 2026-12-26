import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';

const SEED_URL = 'https://www.wattano.ac.th/';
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

const FILE_EXTENSIONS = new Set([
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.csv', '.tsv', '.txt', '.rtf', '.odt', '.ods', '.odp', '.epub',
  '.zip', '.rar', '.7z', '.tar', '.gz',
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg', '.ico', '.tiff',
  '.mp3', '.wav', '.ogg', '.m4a',
  '.mp4', '.avi', '.mov', '.wmv', '.mkv', '.webm',
  '.apk', '.exe', '.dmg', '.iso',
]);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return null;
    }

    u.hostname = u.hostname.toLowerCase();
    u.hash = '';

    if (u.pathname.length > 1) {
      u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    }

    const params = Array.from(u.searchParams.entries());
    if (params.length > 0) {
      params.sort((a, b) => {
        if (a[0] === b[0]) return a[1].localeCompare(b[1]);
        return a[0].localeCompare(b[0]);
      });
      const sorted = new URLSearchParams();
      for (const [key, value] of params) {
        sorted.append(key, value);
      }
      u.search = sorted.toString();
    }

    return u.toString();
  } catch {
    return null;
  }
}

function isFileUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    const ext = path.posix.extname(u.pathname).toLowerCase();
    return FILE_EXTENSIONS.has(ext);
  } catch {
    return false;
  }
}

function getFileInfo(urlStr) {
  try {
    const u = new URL(urlStr);
    const rawName = path.posix.basename(u.pathname);
    let filename = rawName;
    try {
      filename = decodeURIComponent(rawName);
    } catch {
      // คงชื่อเดิมถ้า percent-encoding ไม่สมบูรณ์
    }
    const extension = path.posix.extname(u.pathname).toLowerCase();
    return { filename, extension };
  } catch {
    return { filename: '', extension: '' };
  }
}

function createPageId(finalUrl) {
  return crypto
    .createHash('sha256')
    .update(finalUrl)
    .digest('hex')
    .slice(0, ID_LENGTH);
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

        if (!location || redirects === MAX_REDIRECTS) {
          return null;
        }

        const nextUrl = normalizeUrl(location, currentUrl);
        if (!nextUrl || !isAllowedHost(nextUrl) || isFileUrl(nextUrl)) {
          return null;
        }

        currentUrl = nextUrl;
        continue;
      }

      if (res.status < 200 || res.status >= 300) {
        res.body?.cancel().catch(() => {});
        return null;
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (
        !contentType.includes('text/html') &&
        !contentType.includes('application/xhtml+xml')
      ) {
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
        html = new TextDecoder('utf-8').decode(buffer);
      }

      return {
        finalUrl: normalizeUrl(currentUrl) || currentUrl,
        statusCode: res.status,
        html,
      };
    }

    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function extractMeta($, baseUrl) {
  const meta = {
    description: null,
    keywords: null,
    author: null,
    robots: null,
    canonical: null,
    lang: $('html').attr('lang')?.trim() || null,
    og: {},
    twitter: {},
  };

  const canonicalHref = $('link[rel="canonical"]').first().attr('href');
  if (canonicalHref) {
    meta.canonical = normalizeUrl(canonicalHref, baseUrl) || canonicalHref.trim();
  }

  $('meta').each((_, el) => {
    const content = $(el).attr('content')?.trim();
    if (!content) return;

    const name = $(el).attr('name')?.trim().toLowerCase();
    const property = $(el).attr('property')?.trim().toLowerCase();

    if (name === 'description') meta.description = content;
    else if (name === 'keywords') meta.keywords = content;
    else if (name === 'author') meta.author = content;
    else if (name === 'robots') meta.robots = content;

    if (property?.startsWith('og:')) {
      meta.og[property.slice(3)] = content;
    } else if (name?.startsWith('og:')) {
      meta.og[name.slice(3)] = content;
    }

    if (name?.startsWith('twitter:')) {
      meta.twitter[name.slice(8)] = content;
    } else if (property?.startsWith('twitter:')) {
      meta.twitter[property.slice(8)] = content;
    }
  });

  return meta;
}

function extractHeadings($) {
  const headings = [];
  $('h1, h2, h3, h4, h5, h6').each((_, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (text) {
      headings.push({
        level: el.tagName.toLowerCase(),
        text,
      });
    }
  });
  return headings;
}

function extractTables($) {
  const tables = [];
  $('table').each((_, tableEl) => {
    const $table = $(tableEl);
    const caption =
      $table.find('> caption').first().text().replace(/\s+/g, ' ').trim() || null;
    const headers = [];
    const rows = [];

    const ownRows = $table
      .find('tr')
      .filter((__, tr) => $(tr).closest('table')[0] === tableEl);

    ownRows.each((rowIdx, tr) => {
      const $tr = $(tr);
      const cells = $tr
        .find('th, td')
        .filter((__, cell) => $(cell).closest('tr')[0] === tr);
      if (cells.length === 0) return;

      const values = cells
        .map((__, cell) => $(cell).text().replace(/\s+/g, ' ').trim())
        .get();
      const hasOnlyTh = cells
        .toArray()
        .every((cell) => cell.tagName.toLowerCase() === 'th');
      const inThead = $tr.parent().prop('tagName')?.toLowerCase() === 'thead';

      if (headers.length === 0 && (inThead || (rowIdx === 0 && hasOnlyTh))) {
        headers.push(...values);
      } else {
        rows.push(values);
      }
    });

    if (caption || headers.length > 0 || rows.length > 0) {
      tables.push({ caption, headers, rows });
    }
  });
  return tables;
}

function extractLinksAndFiles($, baseUrl, enqueue) {
  const linkMap = new Map();
  const fileMap = new Map();

  $('a[href]').each((_, el) => {
    const $el = $(el);
    const rawHref = $el.attr('href')?.trim();
    if (!rawHref || rawHref.startsWith('#')) return;

    const normalized = normalizeUrl(rawHref, baseUrl);
    if (!normalized) return;

    const text = $el.text().replace(/\s+/g, ' ').trim();
    const rel = $el.attr('rel')?.trim() || null;
    const isInternal = isAllowedHost(normalized);

    if (isFileUrl(normalized)) {
      const { filename, extension } = getFileInfo(normalized);
      if (!fileMap.has(normalized)) {
        fileMap.set(normalized, {
          url: normalized,
          text,
          filename,
          extension,
          isInternal,
        });
      } else if (!fileMap.get(normalized).text && text) {
        fileMap.get(normalized).text = text;
      }
      return;
    }

    if (!linkMap.has(normalized)) {
      linkMap.set(normalized, {
        url: normalized,
        text,
        isInternal,
        rel,
      });
    } else if (!linkMap.get(normalized).text && text) {
      linkMap.get(normalized).text = text;
    }

    if (isInternal) {
      enqueue(normalized);
    }
  });

  // เก็บ metadata ของไฟล์ที่ฝังผ่าน embed / object เพิ่มเติม
  $('embed[src], object[data]').each((_, el) => {
    const $el = $(el);
    const rawSrc = ($el.attr('src') || $el.attr('data'))?.trim();
    if (!rawSrc) return;

    const normalized = normalizeUrl(rawSrc, baseUrl);
    if (!normalized || !isFileUrl(normalized)) return;

    if (!fileMap.has(normalized)) {
      const { filename, extension } = getFileInfo(normalized);
      fileMap.set(normalized, {
        url: normalized,
        text: $el.attr('title')?.trim() || '',
        filename,
        extension,
        isInternal: isAllowedHost(normalized),
      });
    }
  });

  return {
    links: Array.from(linkMap.values()),
    files: Array.from(fileMap.values()),
  };
}

function extractImages($, baseUrl) {
  const imageMap = new Map();

  $('img').each((_, el) => {
    const $el = $(el);
    const candidates = [
      $el.attr('src'),
      $el.attr('data-src'),
      $el.attr('data-lazy-src'),
      $el.attr('data-original'),
    ];
    const rawSrc = candidates.find(
      (c) => c && !c.trim().toLowerCase().startsWith('data:')
    );
    if (!rawSrc) return;

    const url = normalizeUrl(rawSrc, baseUrl);
    if (!url) return;

    const alt = $el.attr('alt')?.trim() || '';
    const title = $el.attr('title')?.trim() || '';
    const width = $el.attr('width')?.trim() || null;
    const height = $el.attr('height')?.trim() || null;

    if (!imageMap.has(url)) {
      imageMap.set(url, {
        url,
        alt,
        title,
        width,
        height,
        isInternal: isAllowedHost(url),
      });
    } else {
      const existing = imageMap.get(url);
      if (!existing.alt && alt) existing.alt = alt;
      if (!existing.title && title) existing.title = title;
    }
  });

  return Array.from(imageMap.values());
}

function extractForms($, baseUrl) {
  const forms = [];

  $('form').each((_, formEl) => {
    const $form = $(formEl);
    const rawAction = $form.attr('action');
    const action = rawAction
      ? normalizeUrl(rawAction, baseUrl) || rawAction.trim()
      : baseUrl;
    const method = ($form.attr('method') || 'get').trim().toUpperCase();
    const id = $form.attr('id')?.trim() || null;
    const name = $form.attr('name')?.trim() || null;

    const labelMap = new Map();
    $form.find('label[for]').each((__, lbl) => {
      const forId = $(lbl).attr('for')?.trim();
      const txt = $(lbl).text().replace(/\s+/g, ' ').trim();
      if (forId && txt && !labelMap.has(forId)) {
        labelMap.set(forId, txt);
      }
    });

    const fields = [];
    $form.find('input, select, textarea, button').each((__, fieldEl) => {
      const $f = $(fieldEl);
      const tag = fieldEl.tagName.toLowerCase();
      const fieldId = $f.attr('id')?.trim() || null;
      const fieldName = $f.attr('name')?.trim() || null;
      const defaultType =
        tag === 'textarea'
          ? 'textarea'
          : tag === 'select'
            ? 'select'
            : tag === 'button'
              ? 'submit'
              : 'text';
      const type = $f.attr('type')?.trim().toLowerCase() || defaultType;
      const placeholder = $f.attr('placeholder')?.trim() || null;
      const required = $f.attr('required') !== undefined;
      const label = fieldId ? labelMap.get(fieldId) || null : null;

      fields.push({
        tag,
        type,
        name: fieldName,
        id: fieldId,
        label,
        placeholder,
        required,
      });
    });

    forms.push({ action, method, id, name, fields });
  });

  return forms;
}

function extractJsonLd($) {
  const jsonLd = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;
    try {
      jsonLd.push(JSON.parse(raw));
    } catch {
      // ข้าม JSON-LD ที่รูปแบบไม่ถูกต้อง
    }
  });
  return jsonLd;
}

function extractBodyText($) {
  const body = $('body');
  if (body.length === 0) return '';

  const clone = body.clone();
  clone.find('script, style, noscript, svg').remove();

  clone.find('*').contents().each((_, el) => {
    if (el.type === 'comment') {
      $(el).remove();
    }
  });
  clone.contents().each((_, el) => {
    if (el.type === 'comment') {
      $(el).remove();
    }
  });

  clone
    .find(
      'br, p, div, li, tr, h1, h2, h3, h4, h5, h6, section, article, header, footer, nav, aside, blockquote, pre, hr, dt, dd, figcaption'
    )
    .after('\n');
  clone.find('td, th').after(' ');

  return clone
    .text()
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

async function main() {
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const deadline = startedAtMs + MAX_DURATION_MS;

  await fs.rm(OUTPUT_DIR, { recursive: true, force: true });
  await fs.mkdir(PAGES_DIR, { recursive: true });

  const normalizedSeed = normalizeUrl(SEED_URL);
  if (!normalizedSeed) {
    throw new Error(`Invalid seed URL: ${SEED_URL}`);
  }

  const queue = [normalizedSeed];
  let queueIndex = 0;
  let activeWorkers = 0;
  let stoppedByTimeLimit = false;

  const visitedUrls = new Set([normalizedSeed]);
  const savedIds = new Set();
  const pagesIndex = [];

  function enqueue(url) {
    if (stoppedByTimeLimit) return;
    if (!url || !isAllowedHost(url) || isFileUrl(url)) return;
    if (visitedUrls.has(url)) return;
    visitedUrls.add(url);
    queue.push(url);
  }

  async function processPage(requestedUrl) {
    const result = await fetchHtmlWithRedirects(requestedUrl);
    if (!result) return;

    const { finalUrl, statusCode, html } = result;
    const id = createPageId(finalUrl);

    // ยุบรวมตาม finalUrl แบบ atomic ก่อนทำงาน async ต่อไป
    if (savedIds.has(id)) return;
    savedIds.add(id);
    visitedUrls.add(finalUrl);

    const $ = cheerio.load(html);
    const baseHref = $('base[href]').first().attr('href');
    const baseUrl = baseHref ? normalizeUrl(baseHref, finalUrl) || finalUrl : finalUrl;

    const title = $('title').first().text().replace(/\s+/g, ' ').trim();
    const meta = extractMeta($, baseUrl);
    const headings = extractHeadings($);
    const tables = extractTables($);
    const { links, files } = extractLinksAndFiles($, baseUrl, enqueue);
    const images = extractImages($, baseUrl);
    const forms = extractForms($, baseUrl);
    const jsonLd = extractJsonLd($);
    const text = extractBodyText($);
    const fetchedAt = new Date().toISOString();

    const pageData = {
      id,
      url: requestedUrl,
      finalUrl,
      statusCode,
      title,
      meta,
      headings,
      text,
      tables,
      links,
      files,
      images,
      forms,
      jsonLd,
      fetchedAt,
    };

    const pageFilePath = path.join(PAGES_DIR, `${id}.json`);
    await fs.writeFile(pageFilePath, JSON.stringify(pageData), 'utf8');

    pagesIndex.push({
      id,
      url: requestedUrl,
      finalUrl,
      statusCode,
      title,
      description: meta.description || meta.og?.description || '',
      fetchedAt,
      textLength: text.length,
      linksCount: links.length,
      filesCount: files.length,
      imagesCount: images.length,
      tablesCount: tables.length,
    });
  }

  async function worker() {
    while (true) {
      if (stoppedByTimeLimit || Date.now() >= deadline) {
        stoppedByTimeLimit = true;
        return;
      }

      if (queueIndex >= queue.length) {
        if (activeWorkers === 0) {
          return;
        }
        await sleep(100);
        continue;
      }

      const targetUrl = queue[queueIndex++];
      activeWorkers++;

      try {
        await processPage(targetUrl);
      } catch {
        // ข้ามหน้าที่เกิดข้อผิดพลาดโดยไม่บันทึก
      } finally {
        activeWorkers--;
      }

      if (stoppedByTimeLimit || Date.now() >= deadline) {
        stoppedByTimeLimit = true;
        return;
      }

      await sleep(REQUEST_DELAY_MS);
    }
  }

  const workers = Array.from({ length: CONCURRENCY }, () => worker());
  await Promise.all(workers);

  if (pagesIndex.length === 0) {
    console.error(
      'No pages fetched (totalPages === 0). Failing job to keep previous GitHub Pages deployment.'
    );
    process.exit(1);
  }

  pagesIndex.sort((a, b) => a.finalUrl.localeCompare(b.finalUrl));

  const finishedAtMs = Date.now();
  const completed = !stoppedByTimeLimit;
  const indexData = {
    seedUrl: normalizedSeed,
    startedAt,
    updatedAt: new Date(finishedAtMs).toISOString(),
    completed,
    stoppedReason: completed ? null : 'time_limit',
    totalPages: pagesIndex.length,
    durationMs: finishedAtMs - startedAtMs,
    pages: pagesIndex,
  };

  await fs.writeFile(
    path.join(API_DIR, 'index.json'),
    JSON.stringify(indexData),
    'utf8'
  );

  console.log(
    JSON.stringify({
      status: 'ok',
      totalPages: indexData.totalPages,
      completed: indexData.completed,
      stoppedReason: indexData.stoppedReason,
      durationMs: indexData.durationMs,
      queuedUrls: queue.length,
    })
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
