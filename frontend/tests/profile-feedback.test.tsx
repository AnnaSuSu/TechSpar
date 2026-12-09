import { expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import TaskStatusContext from "../src/contexts/TaskStatusContextBase";
import AuthContext, { type AuthContextValue } from "../src/contexts/AuthContextBase";
import Review from "../src/pages/Review";
import TopicDetail from "../src/pages/TopicDetail";
import CopilotDetail from "../src/pages/copilot/DetailView";
import Profile from "../src/pages/Profile";

async function withPage(run: (visit: (page: ReactNode) => Promise<void>) => Promise<void>) {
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
  const root = createRoot(document.body.appendChild(document.createElement("main")));
  const visit = async (page: ReactNode) => {
    await act(async () => { root.render(<MemoryRouter initialEntries={["/redis"]}>{page}</MemoryRouter>); });
  };
  try {
    await run(visit);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    await browser.happyDOM.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("the profile keeps refuted feedback actionable across visits and reloads restored reviews after archival", async () => {
  await withPage(async (visit) => {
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
    const refuteButton = () => [...document.querySelectorAll("button")].find(node => node.textContent?.trim() === "不准");
    const refute = () => act(async () => {
      const button = refuteButton();
      expect(button).toBeDefined();
      button!.click();
    });
    await visit(<Profile key={1} />);
    await refute();
    expect(document.body.textContent).toContain("已标记不准");
    expect(refuteButton()?.disabled).toBe(false);
    await visit(<Profile key={2} />);
    expect(document.body.textContent).toContain("已标记不准");
    await refute();
    expect(feedback).toEqual(Array(2).fill({ point: pattern.point, verdict: "inaccurate" }));
    expect(document.body.textContent).not.toContain(pattern.point);
    expect(document.body.textContent).toContain("今日到期复习");
    expect(document.body.textContent).toContain("数据库 · 事务边界");
  });
});

test("JD restart keeps its request ID on network and busy errors and releases only a conflicting legacy request", async () => {
  await withPage(async (visit) => {
    const token = `h.${btoa(JSON.stringify({ sub: "user-a" }))}.s`;
    const key = "jobprep-draft:user-a:restart:redis";
    const oldId = crypto.randomUUID();
    window.sessionStorage.setItem(key, oldId);
    const labels = { company: "预览公司", position: "预览岗位" };
    const calls: Array<{ request_id: string }> = [];
    globalThis.fetch = (async (url, options) => {
      if (String(url) === "/api/interview/review/redis") return Response.json({
        mode: "jd_prep", meta: { ...labels, preview: labels, jd_text: "原始 JD" }, scores: [],
      });
      calls.push(JSON.parse(String(options?.body)));
      if (calls.length === 1) throw new Error("offline");
      const code = calls.length === 3 ? "job_prep_input_conflict" : undefined;
      return Response.json({ detail: "conflict", code }, { status: 409 });
    }) as typeof fetch;
    await visit(<AuthContext.Provider value={{ token } as AuthContextValue}>
      <Routes><Route path="/:sessionId" element={<Review />} /></Routes>
    </AuthContext.Provider>);
    const restart = () => act(async () => {
      [...document.querySelectorAll("button")].find(node => node.textContent?.trim() === "再次练习")!.click();
    });
    await restart();
    await restart();
    expect(window.sessionStorage.getItem(key)).toBe(oldId);
    await restart();
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call).toMatchObject({ request_id: oldId, company: null, position: null, preview_data: labels });
    expect(window.sessionStorage.getItem(key)).toBeNull();
    await restart();
    expect(calls[3]!.request_id).not.toBe(oldId);
  });
});

test("JD predictions stay outside observed evidence, domain filters and the first-training marker", async () => {
  await withPage(async (visit) => {
    const date = new Date().toISOString();
    const predicted = [
      { point: "预测中的缓存问题", source: "predicted", topic: "后端工程师", first_seen: date },
      { point: "旧预测改善", source: "predicted", improved: true, improved_at: date },
      { point: "已过期预测", source: "predicted", archived: true, archived_reason: "predicted_expired" },
    ];
    let trained = false;
    let markers = 0;
    globalThis.fetch = (async (url) => {
      if (String(url) === "/api/profile/viewed") markers++;
      if (String(url) === "/api/profile") return Response.json({
        stats: { total_sessions: trained ? 1 : 0 },
        view_marker: { at: "2020-01-01T00:00:00Z", total_sessions: 1 },
        weak_points: trained ? [
          ...predicted,
          { point: "实测隔离级别", source: "session", topic: "数据库", first_seen: date },
          { point: "缺失旧来源", topic: "算法" },
          { point: "已恢复的弱点", source: "observed", improved: true, improved_at: date },
          { point: "系统归纳的规律", source: "consolidated" },
          { point: "旧表现信号", axis: "performance" },
        ] : predicted,
      });
      return Response.json({});
    }) as typeof fetch;
    const button = (label: string) => [...document.querySelectorAll("button")].find(node => node.textContent?.trim() === label);
    await visit(<Profile key={1} />);
    expect(document.body.textContent).toContain("还没有训练数据");
    expect(markers).toBe(0);
    await visit(<Profile key={2} />);
    expect(markers).toBe(0);

    trained = true;
    await visit(<Profile key={3} />);
    expect(markers).toBe(1);
    expect(document.body.textContent).toContain("+1 个新薄弱点");
    expect(document.body.textContent).toContain("1 条已改善");
    for (const name of ["已过期预测", "旧表现信号"]) expect(document.body.textContent).not.toContain(name);
    for (const label of ["待改进2", "已改善1", "跨会话规律1", "待验证（JD 预测）2", "算法", "数据库"]) expect(button(label)).toBeDefined();
    await act(async () => button("已改善1")!.click());
    expect(document.body.textContent).not.toContain("旧预测改善");
    await act(async () => button("全部6")!.click());
    expect(button("后端工程师")).toBeUndefined();
    await act(async () => button("数据库")!.click());
    expect(document.body.textContent).not.toContain("预测中的缓存问题");
    await act(async () => button("待验证（JD 预测）2")!.click());
    expect(document.body.textContent).toContain("预测中的缓存问题");
    expect(document.body.textContent).toContain("旧预测改善");
    expect(document.body.textContent).not.toContain("实测隔离级别");
    expect(document.body.textContent).not.toContain("缺失旧来源");
  });
});

test("domain and Copilot pages count active observations when a job title matches a domain", async () => {
  await withPage(async (visit) => {
    const weakPoints = [
      { point: "真实训练记录", source: "session" },
      { point: "旧版无来源记录" },
      { point: "同名岗位预测", source: "predicted" },
      { point: "规律不参与", source: "consolidated" },
      { point: "老表现轴", axis: "performance" },
      { point: "已归档", archived: true },
      { point: "已掌握", improved: true },
    ].map(point => ({ topic: "redis", ...point }));
    globalThis.fetch = (async (url) => {
      if (String(url) === "/api/profile") return Response.json({ weak_points: weakPoints });
      return Response.json({});
    }) as typeof fetch;

    const tasks = { tasks: [], startTask() {}, dismissTask() {}, creatingSessionMode: null, setCreatingSessionMode() {} };
    await visit(<TaskStatusContext.Provider value={tasks}>
      <Routes><Route path="/:topic" element={<TopicDetail />} /></Routes>
    </TaskStatusContext.Provider>);
    const domainText = document.body.textContent;
    for (const item of weakPoints.slice(0, 2)) expect(domainText).toContain(item.point);
    for (const item of weakPoints.slice(2)) expect(domainText).not.toContain(item.point);

    await visit(<CopilotDetail prepId={null} onBack={() => {}} onStartInterview={() => {}} />);
    expect(document.body.textContent).toContain("0 个领域数据及 2 个弱点标记");
  });
});
