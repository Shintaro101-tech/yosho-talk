// What a book is about, looked up on the web once per book (the AI's own knowledge stops
// at its training date, so it doesn't know books published since). Kept on the book as
// `about` (English, for the avatar) and shown on the book's page, where it can be edited.

import { updateBook, getBook } from './store.js';
import { relayReady } from './api.js';
import { responsesText } from './live.js';
import { canUseAI } from './cloud.js';

const INSTRUCTIONS = `Search the web for the book below (it may have been published recently) and write a short brief for an English conversation partner who will talk about it with a reader.
Write in plain English, under 170 words, no links, citations or markdown:
- First line: genre, publication year, and the series and volume if it is part of one.
- Premise: the setup only, in 2–4 sentences. No spoilers: nothing beyond the first chapters.
- Main characters: one short line each (name — who they are).
- Themes: a few words.
If you can't find this book with confidence, reply with exactly NOT_FOUND.`;

const pending = new Map();

// Whether a book still needs looking up (and can be looked up now).
export const needsBookInfo = (book) => Boolean(book?.title && !book.about && !book.aboutTried && relayReady() && canUseAI());

// Looks the book up (once; a second call while it runs gets the same promise).
// Resolves to the text, or '' when nothing was found or the lookup failed.
export function lookUpBook(book, { force = false } = {}) {
  if (!force && !needsBookInfo(book)) return Promise.resolve(book?.about || '');
  const { id, title, author = '' } = book; // as asked (the book object itself changes on edit)
  const input = `"${title}"${author ? ` by ${author}` : ''}`;
  const key = `${id}\n${input}`; // a title fixed meanwhile is a new lookup
  if (pending.has(key)) return pending.get(key);
  const job = responsesText({ kind: 'book', instructions: INSTRUCTIONS, input }).then((text) => {
    const about = /NOT_FOUND/.test(text) ? '' : clean(text);
    const now = getBook(id);
    // The book was deleted, or its title or author changed while looking: not this book.
    if (!now || now.title !== title || (now.author || '') !== (author || '')) return '';
    // Looking again and finding nothing keeps what was there.
    updateBook(id, { about: about || now.about || '', aboutTried: true });
    return about;
  }).catch(() => '') // offline or over the limit: try again another time
    .finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

// Web search answers carry citations like "([site](https://…))": keep the words only.
function clean(text) {
  return text
    .replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*/g, '')
    .trim()
    .slice(0, 1500);
}
