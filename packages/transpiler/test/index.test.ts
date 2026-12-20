import assert from "node:assert/strict";
import { test } from "node:test";
import { PACKAGE_NAME, SCHEMA_VERSION } from "../src/index.ts";
import { SCHEMA_VERSION as PROTOCOL_VERSION } from "../../protocol/src/index.ts";
test("package name", () => assert.equal(PACKAGE_NAME, "@skott-lang/transpiler"));
test("local SCHEMA_VERSION equals protocol", () => assert.equal(SCHEMA_VERSION, PROTOCOL_VERSION));
