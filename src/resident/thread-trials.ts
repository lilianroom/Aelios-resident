import { generateText, type LanguageModel } from "ai";
import { plugOfModel } from "../box-protocol";
import { isRemovedModel } from "../no-model";
import type { StepLike } from "../usage";

// A list is a short-lived set of candidates, not an instruction to call every model.
// Store only successful suggestions, not the catalog or the answers.
const MAX_SAVED = 30;
const MAX_LIST = 2000;
const valid = (id: string) => /^[a-z0-9][a-z0-9_.:-]*(?:\/[a-z0-9][a-z0-9_.:-]*)+$/i.test(id)
  && id.length <= 100 && !plugOfModel(id) && !isRemovedModel(id);

export class ThreadTrials {
  private current?: { ids: Set<string>; at: number };
  private running = false;
  private last = -Infinity;

  constructor(private readonly host: {
    enabled(): boolean;
    busy(): boolean;
    catalog(): Promise<{ models: { id: string }[]; aelios: boolean; error?: string }>;
    model(id: string): LanguageModel;
    record(step: StepLike): void;
    read(): string | undefined;
    save(value: string): void;
  }) {}

  checked(): string[] {
    if (!this.host.enabled()) return [];
    try {
      const ids: unknown = JSON.parse(this.host.read() || "[]");
      return Array.isArray(ids) ? ids.filter(id => typeof id === "string" && valid(id)).slice(0, MAX_SAVED) : [];
    } catch { return []; }
  }

  async list() {
    if (!this.host.enabled()) return { code: "not_configured" };
    if (this.running) return { code: "busy" };
    this.running = true;
    try {
      const catalog = await this.host.catalog();
      if (!catalog.aelios || catalog.error) return { code: "unavailable" };
      const ids = new Set(catalog.models.map(m => m.id).filter(valid).slice(0, MAX_LIST));
      const verified = this.checked();
      this.current = { at: Date.now(), ids };
      return { models: [...ids], verified, remaining: MAX_SAVED - verified.length, limited: ids.size === MAX_LIST };
    } finally { this.running = false; }
  }

  async verify(id: unknown) {
    if (!this.host.enabled()) return { code: "not_configured" };
    if (typeof id !== "string" || !this.current?.ids.has(id) || Date.now() - this.current.at >= 900000) return { code: "expired" };
    if (this.running || this.host.busy()) return { code: "busy" };
    const saved = this.checked();
    if (saved.includes(id)) return { ok: true };
    if (saved.length >= MAX_SAVED) return { code: "thread_catalog_full" };
    if (Date.now() - this.last < 2500) return { code: "wait" };
    this.running = true;
    this.last = Date.now();
    try {
      const result = await generateText({
        model: this.host.model(id), prompt: "Reply with one word: OK", maxOutputTokens: 64,
        maxRetries: 0, abortSignal: AbortSignal.timeout(20000), onStepEnd: step => this.host.record(step)
      });
      if (!this.host.enabled() || result.finishReason !== "stop" || !result.text.trim()) return { code: "failed" };
      this.host.save(JSON.stringify([...saved, id]));
      return { ok: true };
    } catch { return { code: "failed" }; }
    finally { this.running = false; }
  }
}
