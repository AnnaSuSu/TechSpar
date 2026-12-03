import { expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import Profile from "../src/pages/Profile";

test("the profile keeps refuted feedback actionable across visits and reloads restored reviews after archival", async () => {
  const browser = new GlobalWindow({ url: "http://localhost" });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: browser, document: browser.document, localStorage: browser.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const originalFetch = globalThis.fetch;
  const pattern = {
    point: "跨领域规律", source: "consolidated", confidence: 0.8, archived: false,
    user_acknowledged: false, history: [] as Array<{ date: string; event: string }>,
  };
  const observation = { point: "事务边界", topic: "数据库" };
  const feedback: unknown[] = [];
  globalThis.fetch = (async (url, options) => {
    if (String(url) === "/api/profile/pattern/feedback") {
      feedback.push(JSON.parse(String(options?.body)));
      pattern.user_acknowledged = true;
      pattern.confidence = feedback.length === 1 ? 0.5 : 0.2;
      pattern.archived = feedback.length === 2;
      pattern.history.push({ date: new Date().toISOString(), event: "user_refuted" });
      return Response.json(pattern);
    }
    if (String(url) === "/api/profile") return Response.json({
      stats: {}, view_marker: { at: new Date().toISOString() },
      weak_points: [pattern, { ...observation, archived: !pattern.archived }],
      due_reviews: pattern.archived ? [observation] : [],
    });
    return Response.json({});
  }) as typeof fetch;
  const root = createRoot(document.body.appendChild(document.createElement("main")));
  const visit = (key: number) => act(async () => { root.render(<MemoryRouter><Profile key={key} /></MemoryRouter>); });
  const refuteButton = () => [...document.querySelectorAll("button")].find(node => node.textContent?.trim() === "不准");
  const refute = () => act(async () => {
    const button = refuteButton();
    expect(button).toBeDefined();
    button!.click();
  });
  try {
    await visit(1);
    await refute();
    expect(document.body.textContent).toContain("已标记不准");
    expect(refuteButton()?.disabled).toBe(false);
    await visit(2);
    expect(document.body.textContent).toContain("已标记不准");
    await refute();
    expect(feedback).toEqual(Array(2).fill({ point: pattern.point, verdict: "inaccurate" }));
    expect(document.body.textContent).not.toContain(pattern.point);
    expect(document.body.textContent).toContain("今日到期复习");
    expect(document.body.textContent).toContain("数据库 · 事务边界");
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    await browser.happyDOM.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
