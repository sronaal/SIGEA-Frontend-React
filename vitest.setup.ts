import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";

import { sessionStore } from "./src/services/sessionStore";

// The session store is a module singleton shared by every test of a file; reset it before each
// test so a session started by one test never leaks into the next one.
beforeEach(() => {
  sessionStore.set(null);
});

afterEach(() => {
  cleanup();
});
