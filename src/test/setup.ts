import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom has no layout, so there is nothing to observe.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// jsdom has no canvas; text measurement falls back to a default width.
HTMLCanvasElement.prototype.getContext = () => null;

afterEach(cleanup);

// jsdom has no layout; cmdk scrolls the highlighted item into view.
Element.prototype.scrollIntoView ??= () => {};
