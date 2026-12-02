import { session } from "../auth/session";
import { ApiError } from "../api/errors";
import { jobEventSchema, type JobEventDto } from "../api/schemas";
import { api, apiUrl, refreshSession } from "../api/client";
import { APP_DOCUMENT_STATUS, TERMINAL_DOCUMENT_JOB_STATUSES } from "../../features/documents/documents.constants";

export type JobEvent = JobEventDto;
const retriesMax = 5;
const seen = new Map<string, Set<string>>();
export function subscribeJobEvents(
  jobId: string,
  onEvent: (event: JobEvent) => void,
  onError: (error: Error) => void,
  signal?: AbortSignal,
): () => void {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  let stopped = false;
  let retries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = sessionStorage.getItem(`sitepilot:lastEvent:${jobId}`) ?? "";
  const stop = () => {
    stopped = true;
    controller.abort();
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  };
  const dispatch = (eventName: string, id: string | undefined, raw: string) => {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      onError(new Error("Invalid job event JSON."));
      return;
    }
    const parsed = jobEventSchema.safeParse(value);
    if (!parsed.success) {
      onError(new Error("Job event does not match backend contract."));
      return;
    }
    const item = parsed.data;
    if (id) {
      last = id;
      sessionStorage.setItem(`sitepilot:lastEvent:${jobId}`, id);
      const ids = seen.get(jobId) ?? new Set<string>();
      if (ids.has(id)) return;
      ids.add(id);
      if (ids.size > 300) ids.delete(ids.values().next().value as string);
      seen.set(jobId, ids);
    }
    onEvent(item);
    if (
      TERMINAL_DOCUMENT_JOB_STATUSES.includes(item.status) ||
      TERMINAL_DOCUMENT_JOB_STATUSES.includes(eventName)
    )
      stop();
  };
  async function connect() {
    if (stopped || controller.signal.aborted) return;
    try {
      const request = () => {
        const headers = new Headers({ Accept: "text/event-stream" });
        const token = session.getAccessToken();
        if (token) headers.set("Authorization", `Bearer ${token}`);
        if (last) headers.set("Last-Event-ID", last);
        return fetch(apiUrl(`/api/jobs/${encodeURIComponent(jobId)}/events`), {
          headers,
          signal: controller.signal,
          credentials: "include",
        });
      };
      let response = await request();
      if (response.status === 401 && (await refreshSession()))
        response = await request();
      if (response.status === 401) session.clear();
      if (!response.ok || !response.body)
        throw new ApiError(
          `Job event stream unavailable (${response.status}).`,
          response.status,
        );
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!stopped) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          let name = "message",
            id: string | undefined;
          const data: string[] = [];
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith("event:")) name = line.slice(6).trim();
            else if (line.startsWith("id:")) id = line.slice(3).trim();
            else if (line.startsWith("data:")) data.push(line.slice(5).trim());
          }
          if (data.length) dispatch(name, id, data.join("\n"));
        }
        if (done) break;
      }
      if (!stopped) {
        const snapshot = await api.job(jobId, controller.signal);
        dispatch(
          snapshot.status === APP_DOCUMENT_STATUS.READY
            ? "completed"
            : snapshot.status === APP_DOCUMENT_STATUS.FAILED
              ? "failed"
              : "status",
          undefined,
          JSON.stringify({
            ...snapshot,
            createdAt: snapshot.createdAt,
            updatedAt: snapshot.updatedAt,
          }),
        );
      }
    } catch (error) {
      if (stopped || controller.signal.aborted) return;
      onError(
        error instanceof Error
          ? error
          : new Error("Job event stream disconnected."),
      );
    }
    if (!stopped && !controller.signal.aborted) {
      if (retries >= retriesMax) {
        onError(
          new Error("Live updates paused; status polling remains active."),
        );
        return;
      }
      const wait = Math.min(600 * 2 ** retries, 8000);
      retries++;
      timer = setTimeout(() => void connect(), wait);
    }
  }
  void connect();
  return stop;
}
