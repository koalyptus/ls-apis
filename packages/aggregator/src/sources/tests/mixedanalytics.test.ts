import { describe, it, expect, vi } from 'vitest';
import axios from 'axios';
import fetcher from '../mixedanalytics.fetcher';

vi.mock('axios', () => ({
  default: {
    get: vi.fn(),
  },
}));

const artCard = `
<li class="flex flex-col gap-3">
  <div>
    <a href="https://api.artic.edu/docs/#quick-start" target="_blank">Art Institute of Chicago</a>
    <span data-slot="badge">Art &amp; Images</span>
  </div>
  <p>Artwork from the museum</p>
  <div><code>https://api.artic.edu/api/v1/artworks/search?q=cats</code><button>Copy curl</button></div>
</li>`;

const hackerNewsCard = `
<li>
  <div>
    <a href="https://github.com/HackerNews/API">HackerNews</a>
    <span data-slot="badge">  content  </span>
  </div>
  <p>Hacker News &amp; &lt;stories&gt; &#169;</p>
  <div><code>https://hacker-news.firebaseio.com/v0/item/8863.json</code></div>
</li>`;

const unrelatedCard = `
<li>
  <a href="https://mixedanalytics.com/blog">Read our blog</a>
  <p>Unrelated content</p>
</li>`;

function page(cards: string, listAttributes = ''): string {
  return `<html><body>
    <nav><a href="https://mixedanalytics.com/">Home</a></nav>
    <ul><li><a href="https://mixedanalytics.com/about">About</a></li></ul>
    <div>
      <div><input type="search" placeholder="Search 199 APIs..."><button>All</button></div>
      <ul ${listAttributes}>${cards}</ul>
    </div>
  </body></html>`;
}

function mockPage(html: string): void {
  vi.mocked(axios.get).mockResolvedValue({ data: html });
}

describe('sources/mixedanalytics', () => {
  describe('fetchApis', () => {
    it('parses multiple API cards, ignoring unrelated links and list items', async () => {
      mockPage(page(`${unrelatedCard}${artCard}${hackerNewsCard}`));

      const entries = await fetcher.fetchApis();

      expect(entries).toEqual([
        {
          name: 'Art Institute of Chicago',
          description: 'Artwork from the museum',
          link: 'https://api.artic.edu/docs/#quick-start',
          auth: 'no',
          cors: null,
          categories: ['Art & Images'],
          openapiSpec: null,
          sources: ['mixedanalytics'],
        },
        {
          name: 'HackerNews',
          description: 'Hacker News & <stories> ©',
          link: 'https://github.com/HackerNews/API',
          auth: 'no',
          cors: null,
          categories: ['Content'],
          openapiSpec: null,
          sources: ['mixedanalytics'],
        },
      ]);
      expect(axios.get).toHaveBeenCalledWith(fetcher.sourceUrl, { timeout: 15000 });
    });

    it('decodes title and documentation link entities and normalizes categories', async () => {
      mockPage(
        page(`<li><div>
          <a href="http://example.com/docs?x=1&amp;y=2#start">Crypto &amp; Finance &#169;</a>
          <span data-slot="badge">crypto-and_finance</span>
        </div><p>Market &amp; data</p><code>https://example.com/sample</code></li>`)
      );

      const [entry] = await fetcher.fetchApis();

      expect(entry).toMatchObject({
        name: 'Crypto & Finance ©',
        link: 'http://example.com/docs?x=1&y=2#start',
        categories: ['Crypto & Finance'],
        description: 'Market & data',
      });
    });

    it('ignores cards with missing names or missing, relative, malformed and non-HTTP links', async () => {
      const invalidLinks = [
        '',
        ' /relative',
        'ftp://invalid.com',
        'javascript:void(0)',
        'https://',
        'https:example.com',
      ];
      const invalidCards = invalidLinks.map(
        (href) => `<li><div>
          <a ${href ? `href="${href}"` : ''}>Invalid API</a><span data-slot="badge">Test</span>
        </div><p>Invalid entry</p><code>https://example.com/sample</code></li>`
      );
      mockPage(
        page(`${invalidCards.join('')}
          <li><div><a href="https://example.com/docs"> </a><span data-slot="badge">Test</span></div>
            <p>Empty title</p><code>https://example.com/sample</code></li>
          <li><div><span data-slot="badge">Test</span></div>
            <p>No title anchor</p><code>https://example.com/sample</code></li>
          <li><div><a>Missing href</a><span data-slot="badge">Test</span></div>
            <p>Missing href</p><code>https://example.com/sample</code></li>
          ${artCard}`)
      );

      const entries = await fetcher.fetchApis();

      expect(entries.map((entry) => entry.name)).toEqual(['Art Institute of Chicago']);
    });

    it('returns no entries when cards are recognized but none have a valid title link', async () => {
      mockPage(
        page(`<li><div><span data-slot="badge">Test</span></div>
          <p>No title</p><div><a href="https://example.com/sample">Unrelated link</a>
          <code>https://example.com/sample</code></div></li>`)
      );

      await expect(fetcher.fetchApis()).resolves.toEqual([]);
    });

    it('prefers the title anchor beside the badge over other links in a card', async () => {
      mockPage(
        page(`<li><a href="https://example.com/unrelated">Unrelated link</a>
          <div><a href="https://example.com/docs">API</a><span data-slot="badge">Test</span></div>
          <p>Description</p><code>https://example.com/sample</code></li>`)
      );

      const [entry] = await fetcher.fetchApis();

      expect(entry).toMatchObject({ name: 'API', link: 'https://example.com/docs' });
    });

    it('returns null for missing descriptions and falls back to Uncategorized', async () => {
      mockPage(
        page(`<li><div><a href="https://example.com/docs">API</a>
          <span data-slot="badge"> </span></div><p> </p><code>https://example.com/sample</code></li>
          <li><div><a href="https://example.org/docs">Other API</a></div>
          <code>https://example.org/sample</code></li>`)
      );

      const entries = await fetcher.fetchApis();

      expect(entries.map(({ categories, description }) => ({ categories, description }))).toEqual([
        { categories: ['Uncategorized'], description: null },
        { categories: ['Uncategorized'], description: null },
      ]);
    });

    it('returns an empty array for a recognized empty list', async () => {
      mockPage(page(''));
      await expect(fetcher.fetchApis()).resolves.toEqual([]);

      mockPage('<html><body><ul id="api-list"></ul></body></html>');
      await expect(fetcher.fetchApis()).resolves.toEqual([]);

      mockPage('<html><body><ul aria-label="APIs"></ul></body></html>');
      await expect(fetcher.fetchApis()).resolves.toEqual([]);
    });

    it('throws when the API list is absent or its populated structure is unexpected', async () => {
      const error = 'Could not find the expected Mixed Analytics API card list';
      for (const html of [
        '<html><body><p>No API list</p></body></html>',
        '<html><body><ul><li><a href="https://example.com">Unrelated</a></li></ul></body></html>',
        page(unrelatedCard),
        '<html><body><table id="myTable"><tbody><tr><td>Old layout</td></tr></tbody></table></body></html>',
      ]) {
        mockPage(html);
        await expect(fetcher.fetchApis()).rejects.toThrow(error);
      }
    });

    it('propagates request failures', async () => {
      const error = new Error('Request timed out');
      vi.mocked(axios.get).mockRejectedValue(error);

      await expect(fetcher.fetchApis()).rejects.toBe(error);
    });

    it('has the expected fetcher metadata', () => {
      expect(fetcher.name).toBe('mixedanalytics');
      expect(fetcher.sourceUrl).toBe(
        'https://mixedanalytics.com/blog/list-actually-free-open-no-auth-needed-apis/'
      );
    });
  });
});
