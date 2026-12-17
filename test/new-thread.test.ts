import { describe, expect, it } from "vitest";
import { newThreadInitSelection, newThreadSelectionProblem } from "../new-thread";

const VALID = {
  projectId: "proj_1",
  environment: { type: "project-default" },
  providerId: "openai",
  model: "gpt-5",
  reasoningLevel: "high",
  permissionMode: "accept-edits",
};

describe("new-thread composer selection for voice mode", () => {
  it("accepts a complete selection and keeps only the fields spawn needs", () => {
    expect(newThreadSelectionProblem(VALID)).toBeNull();
    expect(newThreadInitSelection({ ...VALID, extra: "ignored" })).toEqual(VALID);
  });

  it.each([
    ["project", { projectId: null }],
    ["provider", { providerId: undefined }],
    ["model", { model: "" }],
    ["environment", { environment: undefined }],
  ])("reports a missing %s instead of starting with an incomplete selection", (word, over) => {
    const problem = newThreadSelectionProblem({ ...VALID, ...over });
    expect(problem).toMatch(/choose|select/i);
    expect(problem).toContain(word);
  });

  it("allows absent reasoning and permission modes without inventing them", () => {
    const { reasoningLevel: _reasoning, permissionMode: _permission, ...selection } = VALID;
    expect(newThreadSelectionProblem(selection)).toBeNull();
    const init = newThreadInitSelection(selection);
    expect(init).not.toHaveProperty("reasoningLevel");
    expect(init).not.toHaveProperty("permissionMode");
    expect(init).toMatchObject({ projectId: "proj_1", providerId: "openai", model: "gpt-5" });
  });

  it("reports a completely missing selection", () => {
    expect(newThreadSelectionProblem(null)).toMatch(/selection|choose/i);
  });
});
