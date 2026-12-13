/**
 * A tiny in-memory DOM, just enough for react-dom/client to mount, update and unmount plain
 * elements and text in node (no jsdom in this project). Use it for tests that need real
 * React behaviour across renders (effects, refs, instance reuse) rather than one-shot
 * renderToString. Not a browser: no layout, no event dispatch through the React tree.
 *
 *   const dom = installFakeDom();          // before importing react-dom/client
 *   const { createRoot } = await import('react-dom/client');
 *   const root = createRoot(dom.container as unknown as Element);
 *   ...
 *   dom.uninstall();
 */

const HTML_NS = 'http://www.w3.org/1999/xhtml';

class FakeNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: FakeDocument;
  namespaceURI = HTML_NS;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  style = { setProperty() {}, removeProperty() {} } as Record<string, unknown>;
  private attrs = new Map<string, string>();
  private text = '';

  constructor(nodeType: number, nodeName: string, doc: FakeDocument, text = '') {
    this.nodeType = nodeType;
    this.nodeName = nodeName.toUpperCase();
    this.ownerDocument = doc;
    this.text = text;
  }

  get tagName(): string {
    return this.nodeName;
  }
  get localName(): string {
    return this.nodeName.toLowerCase();
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): FakeNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes;
    return siblings ? (siblings[siblings.indexOf(this) + 1] ?? null) : null;
  }

  appendChild(child: FakeNode): FakeNode {
    child.parentNode?.removeChild(child);
    this.childNodes.push(child);
    child.parentNode = this;
    return child;
  }
  insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode {
    if (!ref) return this.appendChild(child);
    child.parentNode?.removeChild(child);
    this.childNodes.splice(this.childNodes.indexOf(ref), 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child: FakeNode): FakeNode {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }

  setAttribute(name: string, value: unknown): void {
    this.attrs.set(name, String(value));
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  addEventListener(): void {}
  removeEventListener(): void {}

  get nodeValue(): string {
    return this.text;
  }
  set nodeValue(value: string) {
    this.text = value;
  }
  get data(): string {
    return this.text;
  }
  set data(value: string) {
    this.text = value;
  }
  get textContent(): string {
    return this.nodeType === 3 ? this.text : this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(value: string) {
    if (this.nodeType === 3) {
      this.text = value;
      return;
    }
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (value) this.appendChild(this.ownerDocument.createTextNode(value));
  }
}

class FakeDocument extends EventTarget {
  nodeType = 9;
  visibilityState = 'visible';
  activeElement: FakeNode | null = null;
  defaultView: unknown = null;
  documentElement: FakeNode;
  body: FakeNode;

  constructor() {
    super();
    this.documentElement = this.createElement('html');
    this.body = this.createElement('body');
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): FakeNode {
    return new FakeNode(1, tag, this);
  }
  createElementNS(_ns: string, tag: string): FakeNode {
    return new FakeNode(1, tag, this);
  }
  createTextNode(text: string): FakeNode {
    return new FakeNode(3, '#text', this, text);
  }
}

export interface FakeDom {
  window: EventTarget;
  document: FakeDocument;
  /** A <div> attached to <body> to mount a React root in. */
  container: FakeNode;
  uninstall(): void;
}

/** Install `window` and `document` globals backed by the fake DOM. */
export function installFakeDom(): FakeDom {
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, document: g.document, act: g.IS_REACT_ACT_ENVIRONMENT };
  const doc = new FakeDocument();
  const win = Object.assign(new EventTarget(), {
    document: doc,
    HTMLIFrameElement: class {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  doc.defaultView = win;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  g.window = win;
  g.document = doc;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  return {
    window: win,
    document: doc,
    container,
    uninstall() {
      for (const [key, value] of [['window', saved.window], ['document', saved.document], ['IS_REACT_ACT_ENVIRONMENT', saved.act]] as const) {
        if (value === undefined) delete g[key];
        else g[key] = value;
      }
    },
  };
}
