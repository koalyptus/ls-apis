import axios from 'axios';
import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';
import { normalizeCategory } from '../normalize';
import { isValidUrl } from '../qa/validations';
import type { ApiEntry, SourceFetcher } from '../types';

const PAGE_URL = 'https://mixedanalytics.com/blog/list-actually-free-open-no-auth-needed-apis/';
const REQUEST_TIMEOUT = 15000;

function getTitleLink($: cheerio.CheerioAPI, card: cheerio.Cheerio<Element>) {
  const links = (element: cheerio.Cheerio<Element>) =>
    element.find('a').filter((_i, link) => !$(link).closest('code').length);
  const badge = card.find('span[data-slot="badge"]').first();
  if (badge.length && badge.parent().get(0) !== card.get(0)) {
    const headerLink = links(badge.parent()).first();
    if (headerLink.length) {
      return headerLink;
    }
  }

  const directLink = card.children('a').first();
  if (directLink.length) {
    return directLink;
  }

  return links(card.children().first()).first();
}

function isApiCard($: cheerio.CheerioAPI, card: cheerio.Cheerio<Element>): boolean {
  const badge = card.find('span[data-slot="badge"]').length > 0;
  const sample = card.find('code').length > 0;
  const title = getTitleLink($, card).length > 0;
  return (badge && sample) || (badge && title) || (sample && title);
}

function hasListMarker($: cheerio.CheerioAPI, list: cheerio.Cheerio<Element>): boolean {
  if (/api[-_\s]*list/i.test(list.attr('id') ?? '')) {
    return true;
  }
  if (/^apis?(?:[-_\s]+list)?$|^list of apis?$/i.test(list.attr('aria-label') ?? '')) {
    return true;
  }

  return list
    .prevAll()
    .find('input[type="search"]')
    .toArray()
    .some((input) => {
      const label = `${$(input).attr('placeholder') ?? ''} ${$(input).attr('aria-label') ?? ''}`;
      return /search.*\bapis?\b/i.test(label);
    });
}

const fetcher: SourceFetcher = {
  name: 'mixedanalytics',
  sourceUrl: PAGE_URL,

  async fetchApis(): Promise<ApiEntry[]> {
    const res = await axios.get<string>(PAGE_URL, {
      timeout: REQUEST_TIMEOUT,
    });

    const $ = cheerio.load(res.data);
    const lists = $('ul').filter((_i, el) => {
      const list = $(el);
      return (
        list
          .children('li')
          .toArray()
          .some((card) => isApiCard($, $(card))) || hasListMarker($, list)
      );
    });
    const listWithCards = lists.filter((_i, el) =>
      $(el)
        .children('li')
        .toArray()
        .some((card) => isApiCard($, $(card)))
    );
    const list = (listWithCards.length ? listWithCards : lists).first();
    const cards = list.children('li');

    if (!list.length || (cards.length && !listWithCards.length)) {
      throw new Error(`Could not find the expected Mixed Analytics API card list at ${PAGE_URL}`);
    }

    const entries: ApiEntry[] = [];

    cards.each((_i, el) => {
      const card = $(el);
      if (!isApiCard($, card)) {
        return;
      }

      const titleLink = getTitleLink($, card);
      const name = titleLink.text().trim();
      const link = titleLink.attr('href')?.trim() ?? '';
      if (!name || !/^https?:\/\//i.test(link) || !isValidUrl(link)) {
        return;
      }

      const category = card.find('span[data-slot="badge"]').first().text().trim();
      const description = card.find('p').first().text().trim() || null;

      entries.push({
        name,
        description,
        link,
        auth: 'no',
        cors: null,
        categories: [normalizeCategory(category || 'Uncategorized')],
        openapiSpec: null,
        sources: [fetcher.name],
      });
    });

    return entries;
  },
};

export default fetcher;
