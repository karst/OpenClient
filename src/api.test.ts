import { expect, test } from "vitest";
import { fullName, place, site } from "./api";

test("says which site a project is on", () => {
  expect([place("a/b"), site("a/b")]).toEqual(["github.com/a/b", "github.com"]);
  expect([place("https://codeberg.org/a/b@v1"), site("https://codeberg.org/a/b@v1")]).toEqual(["codeberg.org/a/b@v1", "codeberg.org"]);
});

test("writes a repo the same way as the backend", () => {
  expect(fullName({ host: null, owner: "a", name: "b", git_ref: "v1" })).toBe("a/b@v1");
  expect(fullName({ host: "gitlab.com", owner: "a/c", name: "b", git_ref: null })).toBe("https://gitlab.com/a/c/b");
});
