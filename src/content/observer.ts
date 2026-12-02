export class FormObserver {
  private observer: MutationObserver;
  private observedRoots = new WeakSet<Node>();
  private timer: number | null = null;
  private readonly delayMs: number;
  private readonly onMutation: () => void;

  constructor(onMutation: () => void, delayMs = 300) {
    this.onMutation = onMutation;
    this.delayMs = delayMs;
    this.observer = new MutationObserver((mutations) => {
      let relevant = false;
      for (const m of mutations) {
        const target = m.target;
        if (
          target instanceof Element &&
          target.closest("[data-quickfill-ui='true']")
        ) {
          continue;
        }
        for (const added of Array.from(m.addedNodes)) {
          if (
            added instanceof Element &&
            added.getAttribute("data-quickfill-ui") === "true"
          ) {
            continue;
          }
          relevant = true;
          if (added instanceof Element) {
            this.attachShadowRoots(added);
          }
        }
      }
      if (relevant) {
        this.schedule();
      }
    });
  }

  start(): void {
    const root = document.documentElement || document.body;
    if (!root) return;
    this.observeNode(root);
    this.attachShadowRoots(root);
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.observer.disconnect();
  }

  private observeNode(node: Node): void {
    if (this.observedRoots.has(node)) return;
    this.observedRoots.add(node);
    this.observer.observe(node, { childList: true, subtree: true });
  }

  private attachShadowRoots(root: Element): void {
    if (root.getAttribute("data-quickfill-ui") === "true") return;
    if (root.shadowRoot) {
      this.observeNode(root.shadowRoot);
      for (const child of Array.from(root.shadowRoot.querySelectorAll("*"))) {
        this.attachShadowRoots(child);
      }
    }
    for (const child of Array.from(root.querySelectorAll("*"))) {
      if (child.shadowRoot) {
        this.observeNode(child.shadowRoot);
        this.attachShadowRoots(child);
      }
    }
  }

  private schedule(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
    }
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.onMutation();
    }, this.delayMs);
  }
}
