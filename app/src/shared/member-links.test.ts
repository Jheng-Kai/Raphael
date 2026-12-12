import { expect, test } from "vitest";
import { plainMemberLinks } from "./member-links";

test("a member link becomes its name and every other link stays as written", () => {
  expect(plainMemberLinks("Ask [工程師](member:12), then [**Ops**](member:3).")).toBe("Ask 工程師, then **Ops**.");
  expect(plainMemberLinks("[docs](https://example.com) [x](member:abc) [y](member:)")).toBe("[docs](https://example.com) [x](member:abc) [y](member:)");
});
