// One component mounted in the fake DOM (fakeDom.ts) and used as a person would: clicks, keys, typing, a date typed only
// in part. The fake's focus, scrolling and selectors do nothing; here they are recorded, or work for simple selectors.
import { readFileSync } from 'node:fs';
import { act, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, vi } from 'vitest';
import { FakeElement, findAll, fire, hasClass, installFakeDom, setText, type FakeDocument, type FakeEvent } from './fakeDom';

type Init = Parameters<typeof fire>[2];

/** What a keydown carries, for `send`. */
export const key = (name: string, init: { ctrlKey?: boolean; code?: string; repeat?: boolean } = {}) => ({ ctrlKey: false, code: '', ...init, key: name });

/** Whether `el` fits a selector of tags, .classes, [attributes] and :invalid with a space, > or + between them (its parts). */
function fits(el: FakeElement, parts: readonly string[]): boolean {
  const own = [...parts.at(-1)!.matchAll(/^([a-z]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]|(:invalid)/g)];
  const named = own.every(([, tag, name, attribute, value, invalid]) => {
    if (invalid) return !(el as unknown as HTMLInputElement).validity.valid;
    if (tag) return el.localName === tag;
    if (name) return el.classList.contains(name);
    return value === undefined ? el.hasAttribute(attribute!) : el.getAttribute(attribute!) === value;
  });
  if (!named || parts.length === 1) return named;
  const up = el.parentNode;
  if (!up) return false;
  if (parts.at(-2) === '>') return fits(up, parts.slice(0, -2));
  if (parts.at(-2) === '+') {
    const before = up.children[up.children.indexOf(el) - 1];
    return !!before && fits(before, parts.slice(0, -2));
  }
  return findUp(up, parts.slice(0, -1)) !== null;
}

/** What a screen reader would call `el`, for short: its label or its text. */
const nameOf = (el: FakeElement) => el.getAttribute('aria-label') ?? (findUp(el, ['label']) ?? el).textContent;
const findUp = (el: FakeElement, parts: readonly string[]) => {
  for (let up: FakeElement | null = el; up; up = up.parentNode) if (fits(up, parts)) return up;
  return null;
};

/** The elements in `root` a selector finds; one with another pseudo-class (Dialog's first field) finds none. */
const select = (root: FakeElement, selector: string) =>
  /:(?!invalid)/.test(selector) ? [] : findAll(root, (el) => el !== root && fits(el, selector.split(' ')));

/** The fake DOM for the tests of the describe it is called in, and the ways to use what is mounted there. */
export function mounted() {
  let doc: FakeDocument;
  let createRoot: (typeof import('react-dom/client'))['createRoot'];
  const roots: Root[] = [];
  const nextFrame = () => new Promise<void>((done) => setTimeout(done, 2));
  /** The names of what got the focus, was scrolled into view, and was asked to say what is wrong with its value, in order. */
  const focused: string[] = [];
  const scrolled: string[] = [];
  const asked: string[] = [];
  const half = new Set<FakeElement>(); // date boxes typed only in part
  let onDocument: { type: string; run: (e: FakeEvent) => void }[] = [];

  beforeAll(async () => {
    doc = installFakeDom();
    vi.spyOn(console, 'error').mockImplementation(() => {}); // React's dev warnings about the fake DOM
    Object.assign(doc, {
      oninput: null, // React asks whether the browser knows the event
      addEventListener: (type: string, run: (e: FakeEvent) => void) => void onDocument.push({ type, run }),
      removeEventListener: (type: string, run: unknown) => void (onDocument = onDocument.filter((l) => l.type !== type || l.run !== run)),
    });
    Object.assign(FakeElement.prototype, {
      showModal() {},
      close() {},
      focus(this: FakeElement) {
        focused.push(nameOf(this));
      },
      scrollIntoView(this: FakeElement) {
        scrolled.push(nameOf(this));
      },
      reportValidity(this: FakeElement) {
        asked.push(nameOf(this));
        return !half.has(this);
      },
      querySelector(this: FakeElement, selector: string) {
        return select(this, selector)[0] ?? null;
      },
      querySelectorAll(this: FakeElement, selector: string) {
        return select(this, selector);
      },
      closest(this: FakeElement, selector: string) {
        return findUp(this, selector.split(' '));
      },
    });
    Object.defineProperties(FakeElement.prototype, {
      type: { get: function (this: FakeElement) { return this.getAttribute('type') ?? 'text'; } }, // which input it is, for React
      validity: {
        get: function (this: FakeElement) {
          const inRange = this.value === '' || (this.value >= (this.getAttribute('min') ?? '') && this.value <= (this.getAttribute('max') ?? '~')); // of ISO dates
          return { badInput: half.has(this), valid: !half.has(this) && inRange };
        },
      },
      options: { get: function (this: FakeElement) { return select(this, 'option'); } },
    });
    ({ createRoot } = await import('react-dom/client')); // once the fake DOM is in place: it checks for a DOM when it loads
  });
  afterEach(async () => {
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    await nextFrame(); // a dialog that closes gives the focus back in it
    for (const list of [focused, scrolled, asked]) list.length = 0;
    half.clear();
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const all = (test: (el: FakeElement) => boolean) => findAll(doc.body, test);
  const classed = (name: string) => all(hasClass(name));
  /** An event on `el`, up to the document, then what the app does in the next frame. */
  const send = async (el: FakeElement, type: string, init?: Init): Promise<FakeEvent> => {
    let event!: FakeEvent;
    await act(async () => {
      event = fire(el, type, init);
      onDocument.filter((l) => l.type === type).forEach((l) => l.run(event));
    });
    await act(nextFrame);
    return event;
  };
  const type = (box: FakeElement, value: string) => {
    half.delete(box);
    setText(box, value);
    return send(box, 'input');
  };
  return {
    focused,
    scrolled,
    asked,
    classed,
    send,
    type,
    /** Some parts of a date typed, the rest not: the browser gives no value, and says so in `validity`. */
    typeInPart: async (box: FakeElement) => {
      await type(box, '');
      half.add(box);
    },
    mount: async (element: ReactElement) => {
      const root = createRoot(doc.body.appendChild(doc.createElement('div')) as unknown as HTMLElement);
      roots.push(root);
      await act(async () => root.render(element));
    },
    button: (text: string) => all((el) => el.localName === 'button' && el.textContent === text)[0]!,
    named: (label: string) => all((el) => el.getAttribute('aria-label') === label)[0]!,
    /** The box of a field by the label over it. */
    field: (label: string) => all((el) => el.localName === 'label' && el.textContent.startsWith(label))[0]!.children[0]!,
  };
}

/** A style sheet of src/ui without its comments, on one line: all a test without a browser can see of a layout. */
export const styles = (file: string) =>
  readFileSync(new URL(`../../src/ui/${file}`, import.meta.url), 'utf8').replace(/\/\*[^]*?\*\//g, '').replace(/\s+/g, ' ');

/** What `styles(file)` declares for `selector`, in the windows `media` names if given; '' without such a rule. */
export function rule(file: string, selector: string, media?: string): string {
  const css = styles(file);
  const part = media === undefined ? css : css.split(`@media (${media}) {`).slice(1).map((rest) => rest.slice(0, rest.indexOf('} }') + 1)).join(' ');
  const at = part.lastIndexOf(` ${selector} {`);
  return at < 0 ? '' : part.slice(part.indexOf('{', at) + 1, part.indexOf('}', at)).trim();
}
