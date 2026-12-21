import type { ChatMessage } from "../llm/types.js";

export interface Thread {
  threadId: string;
  authorization?: string;
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
}

const MAX_MESSAGES = 50;
const MAX_CHARS_PER_MESSAGE = 4_000;

export class ThreadStore {
  private readonly threads = new Map<string, Thread>();

  getOrCreate(threadId: string, authorization?: string): Thread {
    let thread = this.threads.get(threadId);
    if (!thread) {
      thread = {
        threadId,
        authorization,
        messages: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      this.threads.set(threadId, thread);
    }
    return thread;
  }

  append(thread: Thread, message: ChatMessage): void {
    thread.messages.push({
      ...message,
      content: message.content.slice(0, MAX_CHARS_PER_MESSAGE),
    });
    if (thread.messages.length > MAX_MESSAGES) {
      thread.messages = thread.messages.slice(-MAX_MESSAGES);
    }
    thread.updatedAt = new Date().toISOString();
  }
}
