const axios = require('axios');
const cheerio = require('cheerio');
const pRetry = require('p-retry');

const USE_PUPPETEER = (process.env.USE_PUPPETEER || 'false').toLowerCase() === 'true';
const TARGET_URL = process.env.TARGET_URL || 'https://casinoscores.com/pt-br/bac-bo/';

let puppeteer;
if (USE_PUPPETEER) {
  // dynamic require to avoid forcing puppeteer install if not used
  puppeteer = require('puppeteer');
}

/**
 * High-level function: attempts lightweight fetch first, falls back to puppeteer if necessary.
 * Returns an array of results mapping to ['P','B','T', ...] (P = player/azul, B = banker/vermelho, T = empate)
 */
async function fetchLatestSequence() {
  // Use pRetry to tolerate occasional network flakiness
  return pRetry(async () => {
    // First attempt: simple GET + cheerio
    const result = await tryCheerioFetch();
    if (result && Array.isArray(result) && result.length) return result;

    // If no result and puppeteer allowed, try puppeteer
    if (USE_PUPPETEER) {
      const res2 = await tryPuppeteerFetch();
      return res2;
    }

    // if unsuccessful, throw to cause retry
    throw new Error('Failed to scrape sequence via cheerio and puppeteer not enabled');
  }, { retries: 2, minTimeout: 1000 });
}

async function tryCheerioFetch() {
  try {
    const headers = {
      'User-Agent': 'Mozilla/5.0 (compatible; BacBoScraper/1.0; +https://yourdomain.example)'
    };
    const resp = await axios.get(TARGET_URL, { headers, timeout: 8000 });
    const html = resp.data;
    const $ = cheerio.load(html);

    // >>> ADAPT THIS SELECTOR to the actual structure of CasinoScores page. <<<
    // Example: maybe results are in a table or a div with class .history
    // We'll try some common patterns and return the first sensible parse.

    // Try 1: look for elements containing "player" or "banker" markers
    let parsed = [];

    // Attempt: find small icons/text in page that represent last results
    // Example placeholder selectors:
    $('.history .result, .results .item, .score-history .item').each((i, el) => {
      const txt = $(el).text().trim().toLowerCase();
      if (txt.includes('player') || txt.includes('jogador') || $(el).hasClass('player')) parsed.push('P');
      else if (txt.includes('banker') || txt.includes('banca') || $(el).hasClass('banker')) parsed.push('B');
      else if (txt.includes('tie') || txt.includes('empate') || $(el).hasClass('tie')) parsed.push('T');
      else {
        // try to parse by icon alt text or aria-label
        const alt = $(el).attr('alt') || $(el).attr('aria-label') || '';
        const la = alt.toLowerCase();
        if (la.includes('player') || la.includes('jogador')) parsed.push('P');
        else if (la.includes('banker') || la.includes('banca')) parsed.push('B');
        else if (la.includes('tie') || la.includes('empate')) parsed.push('T');
      }
    });

    // If no parsed via that, attempt to parse compact history at top as raw text
    if (!parsed.length) {
      const rawText = $('body').text();
      // try to find words "Player", "Banker", "Tie" near "Bac Bo" maybe
      const snippet = rawText.slice(0, 5000).toLowerCase();
      // rudimentary: count occurrences in snippet order
      if (snippet.includes('jogador') || snippet.includes('player')) {
        // fallback: not reliable
      }
    }

    // Attempt additional CSS queries specific to CasinoScores (example guesses)
    if (!parsed.length) {
      // many scoreboard pages use list of spans where class indicates P/B
      $('span[class*="player"], span[class*="banker"], span[class*="tie"]').each((i, el) => {
        const cls = $(el).attr('class') || '';
        if (cls.toLowerCase().includes('player')) parsed.push('P');
        else if (cls.toLowerCase().includes('banker')) parsed.push('B');
        else if (cls.toLowerCase().includes('tie')) parsed.push('T');
      });
    }

    // If we got something, return sanitized array (limit last 100)
    if (parsed.length) return parsed.slice(0, 200);

    // else return null to trigger fallback
    return null;
  } catch (err) {
    console.warn('cheerio fetch failed:', err.message);
    return null;
  }
}

async function tryPuppeteerFetch() {
  if (!puppeteer) throw new Error('Puppeteer not available. Set USE_PUPPETEER=true and install puppeteer.');
  let browser = null;
  try {
    browser = await puppeteer.launch({
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
      headless: true
    });
    const page = await browser.newPage();
    await page.setUserAgent('Mozilla/5.0 (compatible; BacBoScraper/1.0; +https://yourdomain.example)');
    await page.goto(TARGET_URL, { waitUntil: 'networkidle2', timeout: 20000 });

    // Wait a bit for dynamic content (adjust if needed)
    await page.waitForTimeout(1500);

    // Try to extract DOM nodes that represent history
    const result = await page.evaluate(() => {
      const out = [];
      // Heuristic selectors — adapt to actual site:
      const selectors = [
        '.history .item', '.score-history .item', '.results .item', '.history-list li',
        '.gamehistory .entry', '.history span'
      ];
      function mapTextToCode(text) {
        const t = (text || '').toLowerCase();
        if (t.includes('player') || t.includes('jogador')) return 'P';
        if (t.includes('banker') || t.includes('banca')) return 'B';
        if (t.includes('tie') || t.includes('empate')) return 'T';
        // try icon classes
        if (t.includes('p')) return 'P';
        if (t.includes('b')) return 'B';
        return null;
      }

      for (const sel of selectors) {
        const nodes = Array.from(document.querySelectorAll(sel));
        if (nodes.length) {
          nodes.slice(0, 300).forEach(n => {
            let text = n.innerText || n.getAttribute('aria-label') || n.getAttribute('alt') || '';
            const code = mapTextToCode(text);
            if (code) out.push(code);
            else {
              // maybe the item has class names
              const cls = n.className || '';
              if (cls.toLowerCase().includes('player')) out.push('P');
              else if (cls.toLowerCase().includes('banker')) out.push('B');
              else if (cls.toLowerCase().includes('tie')) out.push('T');
            }
          });
        }
        if (out.length) break;
      }

      // If still empty, try scanning images or svg alt/title
      if (!out.length) {
        const imgs = Array.from(document.querySelectorAll('img, svg'));
        imgs.slice(0, 200).forEach(img => {
          const alt = img.getAttribute('alt') || img.getAttribute('title') || '';
          if (alt.toLowerCase().includes('player') || alt.toLowerCase().includes('jogador')) out.push('P');
          else if (alt.toLowerCase().includes('banker') || alt.toLowerCase().includes('banca')) out.push('B');
          else if (alt.toLowerCase().includes('tie') || alt.toLowerCase().includes('empate')) out.push('T');
        });
      }

      return out;
    });

    return result && result.length ? result.slice(0, 300) : null;
  } catch (err) {
    console.warn('puppeteer fetch failed:', err.message);
    return null;
  } finally {
    if (browser) await browser.close();
  }
}

module.exports = { fetchLatestSequence };
