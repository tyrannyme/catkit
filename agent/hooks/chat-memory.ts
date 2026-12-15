import { defineHook } from "eve/hooks";
import { captureChatMemory } from "../lib/chat-memory.ts";

export default defineHook({ events: { "*": captureChatMemory } });
