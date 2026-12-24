// A keyboard focus for the fake DOM (fakeDom.ts), for the tests of where it goes. focus() and blur() move it and send
// the events React and the app listen to, as a browser does; the app's selectors find the elements it moves to.
import { FakeElement, fire, setText, type FakeDocument, type FakeEvent } from './fakeDom';

/** `button`, `.sheet[tabindex]`, `[aria-selected="true"]`, `:disabled`: one element, no combinators. */
const fits = (el: FakeElement, part: string): boolean =>
  (part.match(/^[a-z]+|\.[\w-]+|\[[^\]]+\]|:disabled/g) ?? []).every((test) => {
    if (test[0] === '.') return el.classList.contains(test.slice(1));
    if (test[0] !== '[') return test === ':disabled' ? el.hasAttribute('disabled') : el.localName === test;
    const [name, value] = test.slice(1, -1).split('=');
    return value === undefined ? el.hasAttribute(name!) : el.getAttribute(name!) === value.replaceAll('"', '');
  });

/** Whether a selector list matches: parts as above, one inside the other (`.picker input`). */
const matches = (el: FakeElement, list: string): boolean =>
  list.split(',').some((selector) => {
    const parts = selector.trim().split(/\s+/);
    if (!fits(el, parts.pop()!)) return false;
    let at = el.parentNode;
    return parts.reverse().every((part) => {
      while (at && !fits(at, part)) at = at.parentNode;
      return at !== null;
    });
  });

const inside = (el: FakeElement): FakeElement[] => el.children.flatMap((child) => [child, ...inside(child)]);

/** Gives `doc` a focus; returns the element that has it, <body> when none has. */
export function installFocus(doc: FakeDocument): () => FakeElement {
  let at: FakeElement | null = null;
  // One that is gone from the page or disabled has lost it.
  const active = () => (at && doc.documentElement.contains(at) && !at.hasAttribute('disabled') ? at : doc.body);
  const move = (to: FakeElement | null) => {
    const from = active();
    if (from === (to ?? doc.body)) return;
    at = null;
    if (from !== doc.body) {
      from.listeners.filter((l) => l.type === 'blur').forEach((l) => l.fn({ type: 'blur', target: from } as unknown as FakeEvent));
      fire(from, 'focusout');
    }
    at = to;
    if (to) fire(to, 'focusin');
  };
  Object.defineProperty(doc, 'activeElement', { get: active });
  Object.defineProperty(doc, 'oninput', { value: null }); // React looks for it before it relies on input events
  Object.assign(window, { getSelection: () => ({ rangeCount: 0 }) }); // and follows the selection of the field in use
  const add = (name: string, value: (this: FakeElement, selector: string) => unknown) => Object.defineProperty(FakeElement.prototype, name, { value, configurable: true });
  const read = (name: string, get: (this: FakeElement) => unknown) => Object.defineProperty(FakeElement.prototype, name, { get, configurable: true });
  add('focus', function () {
    if (!this.hasAttribute('disabled')) move(this);
  });
  add('blur', function () {
    if (active() === this) move(null);
  });
  add('select', () => {});
  add('checkVisibility', () => true);
  add('matches', function (selector) {
    return matches(this, selector);
  });
  add('closest', function (selector) {
    for (let el: FakeElement | null = this; el; el = el.parentNode) if (matches(el, selector)) return el;
    return null;
  });
  add('querySelectorAll', function (selector) {
    return inside(this).filter((el) => matches(el, selector));
  });
  add('querySelector', function (selector) {
    return inside(this).find((el) => matches(el, selector)) ?? null;
  });
  read('isConnected', function () {
    return doc.documentElement.contains(this);
  });
  read('tabIndex', function () {
    return Number(this.getAttribute('tabindex') ?? 0);
  });
  read('type', function () {
    return this.getAttribute('type') ?? 'text';
  });
  read('validity', () => ({ badInput: false }));
  read('options', function () {
    return matches(this, 'select') ? inside(this).filter((el) => matches(el, 'option')) : undefined;
  });
  return active;
}

/** Types `text` into a field, over what it has. */
export function typeInto(el: FakeElement, text: string): void {
  setText(el, text);
  fire(el, 'input');
}
