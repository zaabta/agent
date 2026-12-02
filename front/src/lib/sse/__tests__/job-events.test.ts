import { afterEach, describe, expect, it, vi } from "vitest";
import { subscribeJobEvents } from "../job-events";
import { session } from "../../auth/session";
import { http } from "../../api/client";
import { APP_DOCUMENT_STATUS } from "../../../features/documents/documents.constants";
const adapter = http.defaults.adapter;
afterEach(() => {
  http.defaults.adapter = adapter;
  vi.restoreAllMocks();
  session.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
const cursor = "8c3a8f5f-6b31-4ab9-8d46-3cdd1ad83d91";
describe("backend job SSE replay", () => {
  it("sends bearer and Last-Event-ID, forwards durable stage events and deduplicates replay", async () => {
    session.setAccessToken("ephemeral");
    sessionStorage.setItem("sitepilot:lastEvent:job-1", cursor);
    const headers: Headers[] = [];
    let calls = 0;
    const snapshot = {
      jobId: "job-1",
      documentId: "doc-1",
      status: "processing",
      stage: "embedding",
      progress: 30,
      progressDetails: {
        stage: "embedding",
        status: "processing",
        stagePercent: 50,
        overallPercent: 30,
        completedUnits: 3,
        totalUnits: 10,
        unit: "chunks",
        attempt: 1,
        retryCount: 0,
        startedAt: null,
        finishedAt: null,
        elapsedMs: null,
        etaMs: null,
        stages: [],
      },
      queue: {
        state: "active",
        consistency: "consistent",
        attemptsMade: 0,
        attemptsMax: 3,
      },
      retryCount: 0,
      failureCode: null,
      fileSize: 3,
      createdAt: "2026-11-01T10:00:00.000Z",
      updatedAt: "2026-11-01T10:01:00.000Z",
      completedAt: null,
    };
    http.defaults.adapter = async (config) => ({
      data: snapshot,
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    });
    const frame = (id: string, event: string, data: unknown) =>
      `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        headers.push(new Headers(init?.headers));
        calls++;
        const content =
          calls === 1
            ? frame(cursor, "stage", {
                jobId: "job-1",
                documentId: "doc-1",
                stage: "embedding",
                status: "processing",
                attempt: 1,
                startedAt: snapshot.createdAt,
              })
            : frame(cursor, "stage", {
                jobId: "job-1",
                documentId: "doc-1",
                stage: "embedding",
                status: "processing",
                attempt: 1,
                startedAt: snapshot.createdAt,
              }) +
              frame("e8394dd6-cf70-437a-a813-09a3dc277dd0", "completed", {
                ...snapshot,
                status: APP_DOCUMENT_STATUS.READY,
                stage: APP_DOCUMENT_STATUS.READY,
              });
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(content));
              c.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }),
    );
    const updates: string[] = [];
    const close = subscribeJobEvents(
      "job-1",
      (event) => updates.push(event.status),
      () => {},
    );
    await vi.waitFor(() => expect(updates).toEqual(["processing", APP_DOCUMENT_STATUS.READY]));
    expect(headers[0]?.get("Authorization")).toBe("Bearer ephemeral");
    expect(headers[0]?.get("Last-Event-ID")).toBe(cursor);
    close();
  });
});
