import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const appUrl = process.env.WHISPERFLOW_TEST_APP_URL ?? "http://127.0.0.1:3000";
const localEnv = readLocalPublicConfig();
const supabaseUrl =
  process.env.SUPABASE_TEST_URL ?? localEnv.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey =
  process.env.SUPABASE_TEST_PUBLISHABLE_KEY ??
  localEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const dbContainer =
  process.env.REC_QA_DB_CONTAINER ??
  "supabase_db_engine02-qa-final-verification";
const chromePath =
  process.env.REC_BROWSER_EXECUTABLE ??
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const fixtureRoot = path.join(frontendRoot, "tests", "fixtures");
const databaseLabel = "engine02-qa-final-verification";
const allModes = [
  {
    name: "problem",
    url: "/speak",
    fixture: path.join(fixtureRoot, "qa-problem.wav"),
    correctionFixture: path.join(fixtureRoot, "qa-problem-correction.wav"),
    correctionExpected:
      "Please change the problem report title to QA correction check.",
    expected: "Our village water pump has stopped working. It needs repair before the next irrigation cycle.",
  },
  {
    name: "knowledge",
    url: "/speak?mode=knowledge",
    fixture: path.join(fixtureRoot, "qa-knowledge.wav"),
    correctionFixture: path.join(fixtureRoot, "qa-knowledge-correction.wav"),
    correctionExpected:
      "Please change the knowledge report title to QA correction check.",
    expected: "In my experience, mulching keeps soil moist and improves crop growth. It works well during the dry season.",
  },
];
const requestedMode = process.env.REC_BROWSER_MODE?.trim().toLowerCase();
assert.ok(
  !requestedMode || allModes.some((mode) => mode.name === requestedMode),
  "REC_BROWSER_MODE must be problem or knowledge.",
);
const modes = requestedMode
  ? allModes.filter((mode) => mode.name === requestedMode)
  : allModes;
const createdUsers = [];
const createdRecordings = [];
const results = [];

function stage(message) {
  console.log(`[browser-qa] ${message}`);
}

function localFetch(input, init = {}) {
  return fetch(input, { ...init, signal: AbortSignal.timeout(30_000) });
}

function readLocalPublicConfig() {
  const envPath = path.join(frontendRoot, ".env.local");
  if (!existsSync(envPath)) {
    return {};
  }
  const values = {};
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(
      /^\s*(NEXT_PUBLIC_SUPABASE_URL|NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)\s*=\s*(.*?)\s*$/,
    );
    if (match) {
      values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  }
  return values;
}

function assertLoopback(value, label) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid local URL.`);
  }
  assert.equal(url.protocol, "http:", `${label} must use local HTTP.`);
  assert.ok(
    ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname),
    `${label} must resolve to loopback.`,
  );
  return url;
}

function getPath(value) {
  return new URL(value).pathname;
}

function runSql(sql) {
  return execFileSync(
    "docker",
    [
      "exec",
      dbContainer,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-q",
      "-X",
      "-A",
      "-t",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      sql,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

function assertQaDatabase() {
  const project = execFileSync(
    "docker",
    [
      "inspect",
      "--format",
      '{{ index .Config.Labels "com.docker.compose.project" }}',
      dbContainer,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
  assert.equal(
    project,
    databaseLabel,
    "Refusing to create test records outside the isolated QA database.",
  );
  assert.equal(runSql("SELECT 1;"), "1");
}

function assertUuid(value, label) {
  assert.match(
    value,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    `${label} must be a UUID.`,
  );
}

function words(value) {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2);
}

function phraseMatch(expected, actual) {
  const expectedWords = [...new Set(words(expected))];
  const actualWords = new Set(words(actual));
  const matches = expectedWords.filter((word) => actualWords.has(word));
  return {
    ratio: matches.length / expectedWords.length,
    matchingWordCount: matches.length,
  };
}

function wavDurationMs(filePath) {
  const data = readFileSync(filePath);
  assert.equal(data.toString("ascii", 0, 4), "RIFF", "Fixture must be WAV.");
  assert.equal(data.toString("ascii", 8, 12), "WAVE", "Fixture must be WAV.");
  let bytesPerSecond = 0;
  let dataSize = 0;
  for (let offset = 12; offset + 8 <= data.length; ) {
    const chunkName = data.toString("ascii", offset, offset + 4);
    const chunkSize = data.readUInt32LE(offset + 4);
    if (chunkName === "fmt " && chunkSize >= 16) {
      bytesPerSecond = data.readUInt32LE(offset + 16);
    } else if (chunkName === "data") {
      dataSize = chunkSize;
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  assert.ok(bytesPerSecond > 0 && dataSize > 0, "Fixture has invalid WAV chunks.");
  return Math.round((dataSize / bytesPerSecond) * 1000);
}

function recorderProbe() {
  const state = {
    microphoneRequests: 0,
    streams: [],
    recorders: [],
    uploads: [],
  };
  window.__recQaCapture = state;
  const mediaDevicesPrototype = Object.getPrototypeOf(navigator.mediaDevices);
  const originalGetUserMedia = mediaDevicesPrototype.getUserMedia;
  mediaDevicesPrototype.getUserMedia = async function (...args) {
    state.microphoneRequests += 1;
    const stream = await originalGetUserMedia.apply(this, args);
    state.streams.push(
      stream.getAudioTracks().map((track) => ({
        label: track.label,
        settings: track.getSettings(),
      })),
    );
    return stream;
  };

  const originalStart = MediaRecorder.prototype.start;
  MediaRecorder.prototype.start = function (...args) {
    const recorder = this;
    const capture = {
      mimeType: recorder.mimeType,
      chunks: [],
      startedAt: performance.now(),
    };
    state.recorders.push(capture);
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data?.size) {
        capture.chunks.push(event.data);
      }
    });
    recorder.addEventListener("stop", () => {
      capture.elapsedMs = performance.now() - capture.startedAt;
      capture.blob = new Blob(capture.chunks, { type: recorder.mimeType });
    });
    return originalStart.apply(recorder, args);
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    this.__recQaPath = new URL(url, location.href).pathname;
    return originalOpen.call(this, method, url, ...args);
  };
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    if (this.__recQaPath === "/api/recordings" && body instanceof Blob) {
      const upload = { size: body.size, type: body.type, base64: null };
      state.uploads.push(upload);
      body.arrayBuffer().then((buffer) => {
        const bytes = new Uint8Array(buffer);
        let binary = "";
        for (let offset = 0; offset < bytes.length; offset += 32_768) {
          binary += String.fromCharCode(
            ...bytes.subarray(offset, offset + 32_768),
          );
        }
        upload.base64 = btoa(binary);
      });
    }
    return originalSend.call(this, body);
  };
}

async function createRegisteredUser(label) {
  stage(`creating synthetic ${label} account`);
  const suffix = randomUUID();
  const email = `rec-browser-${suffix}@example.test`;
  const password = `Qa-${randomUUID()}!`;
  const fullName = `REC Browser QA ${suffix.slice(0, 8)}`;
  const supabase = createClient(supabaseUrl, publishableKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        full_name: fullName,
        roles: ["Citizen"],
        capabilities: ["citizen"],
        reporting_privacy: "private",
        accepted_terms: true,
      },
    },
  });
  assert.ifError(error);
  const user = data.user;
  const accessToken = data.session?.access_token;
  assert.ok(user?.id && accessToken, `Local Auth did not create a ${label} session.`);
  assertUuid(user.id, "Synthetic account ID");
  const account = { id: user.id, email, password, accessToken };
  createdUsers.push(account);

  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };
  const registrationResponse = await localFetch(
    new URL("/api/auth/register", appUrl),
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        fullName,
        roles: ["Citizen"],
        capabilities: ["citizen"],
        reportingPrivacy: "private",
        acceptedTerms: true,
      }),
    },
  );
  assert.ok(
    registrationResponse.ok,
    `Synthetic ${label} account registration failed (${registrationResponse.status}).`,
  );
  const profileResponse = await localFetch(new URL("/api/profile", appUrl), {
    method: "PATCH",
    headers,
    body: JSON.stringify({
      fullName,
      bio: "",
      preferredLanguage: "en",
      reportingPrivacy: "private",
      profilePicturePath: null,
      roles: ["Citizen"],
      capabilities: ["citizen"],
    }),
  });
  assert.ok(
    profileResponse.ok,
    `Synthetic ${label} profile setup failed (${profileResponse.status}).`,
  );
  return account;
}

async function loginTestAccount(context, account) {
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.setDefaultNavigationTimeout(30_000);
  stage("signing in to the local application");
  await page.goto(new URL("/login", appUrl).href);
  await page.getByLabel("Email").fill(account.email);
  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await page.waitForURL((url) => url.pathname === "/dashboard", {
    timeout: 30_000,
  });
  return page;
}

async function runVoiceCorrection(mode, owner, workflowSnapshot) {
  stage(`launching correction microphone for ${mode.name}`);
  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-audio-capture=${mode.correctionFixture}`,
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  let context;
  try {
    context = await browser.newContext({ permissions: ["microphone"] });
    await context.grantPermissions(["microphone"], {
      origin: new URL(appUrl).origin,
    });
    await context.addInitScript(recorderProbe);
    await context.addInitScript(
      ({ key, snapshot }) => {
        if (location.pathname === "/speak") {
          sessionStorage.setItem(key, snapshot);
        }
      },
      { key: "rec-report-workflow", snapshot: workflowSnapshot },
    );
    const page = await loginTestAccount(context, owner);
    await page.goto(new URL(mode.url, appUrl).href);
    await page
      .getByRole("heading", {
        name:
          mode.name === "knowledge"
            ? "Review your Knowledge Report"
            : "Review your report",
      })
      .waitFor();
    stage(`${mode.name}: correction review restored`);

    let uploadRequest = null;
    page.on("request", (request) => {
      if (
        getPath(request.url()) === "/api/recordings" &&
        request.method() === "POST"
      ) {
        uploadRequest = {
          authorization: request.headers().authorization,
          durationHeader: request.headers()["x-recording-duration-ms"],
        };
      }
    });

    await page.getByRole("button", { name: "Start recording" }).click();
    stage(`${mode.name}: correction recording started`);
    await page
      .getByRole("button", { name: "Stop recording" })
      .waitFor({ state: "visible", timeout: 25_000 });
    await page.waitForFunction(
      () => window.__recQaCapture?.microphoneRequests > 0,
      null,
      { timeout: 10_000 },
    );
    await page.waitForTimeout(
      Math.max(3_200, wavDurationMs(mode.correctionFixture) + 300),
    );
    await page.getByRole("button", { name: "Stop recording" }).click();
    await page.locator("#voice-preview").waitFor({ timeout: 20_000 });
    stage(`${mode.name}: correction preview available`);
    const capture = await page.evaluate(() => {
      const result = window.__recQaCapture?.recorders.at(-1);
      return result
        ? {
            mimeType: result.mimeType,
            elapsedMs: result.elapsedMs,
            chunkSizes: result.chunks.map((chunk) => chunk.size),
            size: result.blob?.size ?? 0,
          }
        : null;
    });
    assert.ok(capture?.chunkSizes.some((size) => size > 0));
    assert.ok(capture.size > 0);
    assert.ok(capture.elapsedMs >= 2_000);

    const uploadResponsePromise = page.waitForResponse(
      (response) =>
        getPath(response.url()) === "/api/recordings" &&
        response.request().method() === "POST",
      { timeout: 45_000 },
    );
    const speechResponsePromise = page.waitForResponse(
      (response) =>
        getPath(response.url()) === "/api/speech/transcribe" &&
        response.request().method() === "POST",
      { timeout: 240_000 },
    );
    void speechResponsePromise.catch(() => {});
    void uploadResponsePromise.catch(() => {});
    stage(`${mode.name}: submitting correction audio for private transcription`);
    await page
      .getByRole("button", { name: "Save privately and transcribe" })
      .click();

    const uploadResponse = await uploadResponsePromise;
    assert.equal(
      uploadResponse.status(),
      201,
      `Correction audio upload failed (${uploadResponse.status()}).`,
    );
    const uploadResult = await uploadResponse.json();
    const recording = uploadResult.recording;
    assert.ok(recording?.recording_id);
    const extensionByType = {
      "audio/webm": "webm",
      "audio/ogg": "ogg",
      "audio/mp4": "m4a",
      "audio/wav": "wav",
    };
    const extension =
      extensionByType[recording.content_type.split(";", 1)[0].toLowerCase()];
    assert.ok(extension);
    const storagePath = `${owner.id}/${recording.recording_id}.${extension}`;
    createdRecordings.push({
      id: recording.recording_id,
      userId: owner.id,
      owner,
      extension,
      storagePath,
    });
    assert.equal(recording.size_bytes, capture.size);
    assert.equal(
      recording.content_type.toLowerCase(),
      capture.mimeType.split(";", 1)[0].toLowerCase(),
    );
    assert.ok(uploadRequest?.authorization?.startsWith("Bearer "));
    assert.ok(Number(uploadRequest.durationHeader) > 0);

    const speechResponse = await speechResponsePromise;
    assert.ok(
      speechResponse.ok(),
      `Correction transcription failed (${speechResponse.status()}).`,
    );
    const speech = await speechResponse.json();
    assert.equal(speech.audio_id, recording.recording_id);
    assert.equal(speech.model_name, "sarvam/saaras:v4");
    const match = phraseMatch(mode.correctionExpected, speech.original_transcript);
    assert.ok(
      match.ratio >= 0.6,
      `Correction transcript did not match the spoken instruction (${match.matchingWordCount} words).`,
    );
    await page.waitForFunction(
      () => Boolean(document.querySelector("#report-voice-correction")?.value?.trim()),
      null,
      { timeout: 30_000 },
    );
    stage(`${mode.name}: correction transcript visible in review`);
    const recognizedCorrection = await page
      .locator("#report-voice-correction")
      .inputValue();
    assert.ok(
      phraseMatch(mode.correctionExpected, recognizedCorrection).ratio >= 0.6,
      "The correction UI did not preserve the transcribed instruction.",
    );

    const previousTitle = await page.evaluate((knowledgeMode) => {
      const report = JSON.parse(
        sessionStorage.getItem("rec-report-workflow") ?? "null",
      )?.report;
      return knowledgeMode
        ? report?.knowledge_report?.knowledge_title
        : report?.title;
    }, mode.name === "knowledge");
    const correctionResponsePromise = page.waitForResponse(
      (response) =>
        getPath(response.url()) === "/api/voice/correction" &&
        response.request().method() === "POST",
      { timeout: 240_000 },
    );
    await page
      .getByRole("button", { name: "Apply voice correction" })
      .click();
    const correctionResponse = await correctionResponsePromise;
    const correctionPatch = await correctionResponse.json();
    assert.ok(
      correctionResponse.ok(),
      `Voice correction failed (${correctionResponse.status()}, ${correctionPatch.error ?? "unknown"}).`,
    );
    const expectedKey = "title";
    assert.deepEqual(Object.keys(correctionPatch), [expectedKey]);
    assert.ok(
      typeof correctionPatch[expectedKey] === "string" &&
        correctionPatch[expectedKey].trim().length >= 3,
    );
    assert.notEqual(
      correctionPatch.title,
      previousTitle,
      "The correction provider returned the existing title unchanged.",
    );
    stage(`${mode.name}: correction patch returned and changed the title`);
    await page.getByRole("button", { name: "Correction applied" }).waitFor();
    const correctedUiState = await page.evaluate((knowledgeMode) => {
      const report = JSON.parse(
        sessionStorage.getItem("rec-report-workflow") ?? "null",
      )?.report;
      const selector = knowledgeMode
        ? "#knowledge-knowledge_title"
        : "#review-title";
      return {
        formTitle: document.querySelector(selector)?.value ?? null,
        savedTitle: knowledgeMode
          ? report?.knowledge_report?.knowledge_title
          : report?.title,
      };
    }, mode.name === "knowledge");
    stage(
      `${mode.name}: correction UI values match=${correctedUiState.formTitle === correctionPatch.title}, saved=${correctedUiState.savedTitle === correctionPatch.title}`,
    );
    assert.equal(correctedUiState.formTitle, correctionPatch.title);
    assert.equal(correctedUiState.savedTitle, correctionPatch.title);
    stage(`${mode.name}: correction reflected in the review form`);
    return {
      recording: "PASS",
      transcription: "PASS",
      correction: "PASS",
      correctedField: expectedKey,
    };
  } finally {
    await context?.close();
    await browser.close();
  }
}

function correctionWorkflowSnapshot(mode) {
  const knowledge = mode.name === "knowledge";
  return JSON.stringify({
    stage: "review",
    report: {
      report_type: mode.name,
      scope: knowledge ? "business" : "public",
      title: knowledge
        ? "Dry-season mulching techniques"
        : "Village pump repair request",
      summary: "Synthetic QA report prepared for voice correction.",
      category: knowledge ? "customers" : "water",
      severity: 2,
      severity_reason: "Estimate: this is a synthetic QA report.",
      location_text: null,
      responsible_party: null,
      detected_language: "English",
      tags: ["qa", "synthetic", "voice"],
      affected_people: null,
      required_solution: null,
      ...(knowledge
        ? {
            knowledge_report: {
              knowledge_title: "Dry-season mulching techniques",
              introduction: "Synthetic knowledge report for QA.",
              category: "agriculture",
              topic: "mulching",
              contributor_expertise: "Synthetic QA contributor",
              main_topic: "soil care",
              background_context: "Synthetic background.",
              detailed_explanation: "Synthetic explanation for QA testing.",
              core_concepts: [],
              key_insights: [],
              experiences_shared: [],
              problems_identified: [],
              methods_approaches: [],
              step_by_step_process: [],
              tools_resources: [],
              best_practices: [],
              common_mistakes: [],
              challenges_limitations: [],
              solutions_discussed: [],
              results_reported: [],
              lessons_learned: [],
              important_warnings: [],
              different_perspectives: [],
              unanswered_questions: [],
              recommendations: [],
              original_transcript: "Synthetic knowledge report for QA.",
              ai_summary: "Synthetic summary for QA.",
            },
          }
        : {}),
      transcript: "Synthetic voice report for QA correction.",
      originalTranscript: "Synthetic voice report for QA correction.",
      sourceTranscript: "Synthetic voice report for QA correction.",
      translatedTranscript: "Synthetic voice report for QA correction.",
      reportLanguageTranscript: "Synthetic voice report for QA correction.",
      originalLanguageCode: "en-IN",
      targetLanguageCode: "hi-IN",
      reportLanguageCode: "hi-IN",
      lat: null,
      lng: null,
      source: "ai",
    },
    visibility: "",
    consent: false,
    reportId: null,
    publishedAt: null,
  });
}

async function runCorrectionOnly(mode) {
  const owner = await createRegisteredUser(`${mode.name} correction owner`);
  const correction = await runVoiceCorrection(
    mode,
    owner,
    correctionWorkflowSnapshot(mode),
  );
  return { mode: mode.name, ...correction };
}

async function runWorkflow(mode) {
  stage(`launching virtual microphone for ${mode.name}`);
  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-audio-capture=${mode.fixture}`,
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  let ownerContext;
  try {
    ownerContext = await browser.newContext({ permissions: ["microphone"] });
    await ownerContext.grantPermissions(
      ["microphone"],
      { origin: new URL(appUrl).origin },
    );
    await ownerContext.addInitScript(recorderProbe);
    const owner = await createRegisteredUser(`${mode.name} owner`);
    const page = await loginTestAccount(ownerContext, owner);
    const foreign = await createRegisteredUser(`${mode.name} non-owner`);
    assert.notEqual(owner.id, foreign.id);

    page.setDefaultTimeout(20_000);
    page.setDefaultNavigationTimeout(30_000);
    stage(`${mode.name}: opened speak workflow`);
    await page.goto(new URL(mode.url, appUrl).href);
    await page.getByRole("heading", {
      name: mode.name === "knowledge" ? "Share Your Knowledge" : "Speak your problem",
    }).waitFor();
    await page.getByLabel("Spoken language").selectOption("en-IN");
    await page.getByLabel("Report language").first().selectOption("hi-IN");

    let uploadRequest = null;
    page.on("request", (request) => {
      if (
        getPath(request.url()) === "/api/recordings" &&
        request.method() === "POST"
      ) {
        uploadRequest = {
          body: request.postDataBuffer(),
          authorization: request.headers().authorization,
          durationHeader: request.headers()["x-recording-duration-ms"],
        };
      }
    });

    stage(`${mode.name}: starting existing MediaRecorder flow`);
    await page
      .getByRole("button", { name: "Start recording" })
      .click({ timeout: 15_000 });
    stage(`${mode.name}: start action returned`);
    await page
      .getByRole("button", { name: "Stop recording" })
      .waitFor({ state: "visible", timeout: 25_000 });
    stage(`${mode.name}: recording state is active`);
    await page.waitForFunction(
      () => window.__recQaCapture?.microphoneRequests > 0,
      null,
      { timeout: 10_000 },
    );
    await page.waitForTimeout(Math.max(3_200, wavDurationMs(mode.fixture) + 300));
    stage(`${mode.name}: microphone stream active; stopping MediaRecorder`);
    const timerBeforeStop = await page
      .getByLabel("Recording duration")
      .textContent();
    await page.getByRole("button", { name: "Stop recording" }).click();
    stage(`${mode.name}: Stop recording action returned`);
    const preview = page.locator("#voice-preview");
    await preview.waitFor({ timeout: 20_000 });
    stage(`${mode.name}: preview element available`);

    const capture = await page.evaluate(async () => {
      const result = window.__recQaCapture?.recorders.at(-1);
      if (!result?.blob) {
        return null;
      }
      return {
        mimeType: result.mimeType,
        elapsedMs: result.elapsedMs,
        chunkSizes: result.chunks.map((chunk) => chunk.size),
        size: result.blob.size,
        base64: await (async (blob) => {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          let binary = "";
          for (let offset = 0; offset < bytes.length; offset += 32_768) {
            binary += String.fromCharCode(
              ...bytes.subarray(offset, offset + 32_768),
            );
          }
          return btoa(binary);
        })(result.blob),
        microphoneRequests: window.__recQaCapture.microphoneRequests,
        audioTracks: window.__recQaCapture.streams.at(-1),
      };
    });
    assert.ok(capture, "The existing MediaRecorder did not finalize a Blob.");
    assert.ok(capture.microphoneRequests > 0, "getUserMedia was not called.");
    assert.ok(capture.audioTracks?.length > 0, "No audio track was granted.");
    assert.ok(capture.chunkSizes.some((size) => size > 0), "No audio chunks arrived.");
    assert.ok(capture.size > 0, "The final MediaRecorder Blob is empty.");
    assert.match(capture.mimeType, /^audio\/(webm|ogg|mp4|wav)/i);
    assert.ok(capture.elapsedMs >= 2_000, "Recording elapsed time was too short.");
    assert.ok(timerBeforeStop, "The recording timer was not displayed.");

    const previewDetails = await preview.evaluate(async (audio) => {
      const blob = await fetch(audio.src).then((response) => response.blob());
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 32_768) {
        binary += String.fromCharCode(
          ...bytes.subarray(offset, offset + 32_768),
        );
      }
      let decodedDuration = null;
      try {
        const context = new AudioContext();
        decodedDuration = (
          await context.decodeAudioData(buffer.slice(0))
        ).duration;
        await context.close();
      } catch {
        decodedDuration = null;
      }
      return {
        size: blob.size,
        type: blob.type,
        duration: audio.duration,
        readyState: audio.readyState,
        errorCode: audio.error?.code ?? null,
        decodedDuration,
        base64: btoa(binary),
      };
    });
    assert.ok(
      (Number.isFinite(previewDetails.duration) && previewDetails.duration > 0) ||
        (Number.isFinite(previewDetails.decodedDuration) &&
          previewDetails.decodedDuration > 0),
      `Preview duration could not be decoded (readyState=${previewDetails.readyState}, error=${previewDetails.errorCode}).`,
    );
    assert.equal(previewDetails.size, capture.size);
    assert.equal(
      previewDetails.base64,
      capture.base64,
      "Preview does not contain the MediaRecorder chunks.",
    );
    const playback = await preview.evaluate(async (audio) => {
      await Promise.race([
        audio.play(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("preview_playback_timeout")), 5_000),
        ),
      ]);
      const started = !audio.paused && audio.currentTime >= 0;
      audio.pause();
      return { started, errorCode: audio.error?.code ?? null };
    });
    assert.equal(playback.started, true, "Audio preview did not start.");
    assert.equal(playback.errorCode, null, "Audio preview reported a playback error.");
    stage(`${mode.name}: preview played (${capture.size} bytes, ${capture.mimeType})`);

    const uploadResponsePromise = page.waitForResponse(
      (response) =>
        getPath(response.url()) === "/api/recordings" &&
        response.request().method() === "POST",
      { timeout: 45_000 },
    );
    const speechResponsePromise = page.waitForResponse(
      (response) =>
        getPath(response.url()) === "/api/speech/transcribe" &&
        response.request().method() === "POST",
      { timeout: 240_000 },
    );
    void speechResponsePromise.catch(() => {});
    const translationResponsePromise = page.waitForResponse(
      (response) =>
        getPath(response.url()) === "/api/translate" &&
        response.request().method() === "POST",
      { timeout: 240_000 },
    );
    void translationResponsePromise.catch(() => {});
    let structureRequestBody = null;
    page.on("request", (request) => {
      if (
        getPath(request.url()) === "/api/structure" &&
        request.method() === "POST"
      ) {
        structureRequestBody = JSON.parse(request.postData() ?? "{}");
      }
    });
    const structureResponsePromise = page.waitForResponse(
      (response) =>
        getPath(response.url()) === "/api/structure" &&
        response.request().method() === "POST",
      { timeout: 240_000 },
    );
    void structureResponsePromise.catch(() => {});
    await page
      .getByRole("button", { name: "Save privately and transcribe" })
      .click();

    const uploadResponse = await uploadResponsePromise;
    stage(`${mode.name}: authenticated audio upload returned ${uploadResponse.status()}`);
    await page.waitForFunction(
      () => typeof window.__recQaCapture?.uploads.at(-1)?.base64 === "string",
      null,
      { timeout: 10_000 },
    );
    const uploadBlob = await page.evaluate(() => ({
      size: window.__recQaCapture.uploads.at(-1).size,
      type: window.__recQaCapture.uploads.at(-1).type,
      base64: window.__recQaCapture.uploads.at(-1).base64,
    }));
    const uploadedBytes = Buffer.from(uploadBlob.base64, "base64");
    assert.equal(uploadedBytes.length, capture.size);
    assert.equal(uploadBlob.type, previewDetails.type);
    assert.equal(
      Buffer.compare(Buffer.from(capture.base64, "base64"), uploadedBytes),
      0,
      "The XHR upload body differs from the preview Blob.",
    );
    if (!uploadResponse.ok()) {
      const errorBody = await uploadResponse.json().catch(() => ({}));
      const diagnosticPath = path.join(
        tmpdir(),
        `rec-browser-${mode.name}-${randomUUID()}.webm`,
      );
      writeFileSync(diagnosticPath, uploadedBytes);
      throw new Error(
        `Private upload failed (${uploadResponse.status()}, ${errorBody.error ?? "unknown"}); synthetic capture saved for local diagnosis at ${diagnosticPath}.`,
      );
    }
    const uploadResult = await uploadResponse.json();
    const recording = uploadResult.recording;
    assert.ok(recording?.recording_id);
    assertUuid(recording.recording_id, "Recording ID");
    const extensionByType = {
      "audio/webm": "webm",
      "audio/ogg": "ogg",
      "audio/mp4": "m4a",
      "audio/wav": "wav",
    };
    const extension = extensionByType[recording.content_type];
    assert.ok(extension, "The upload returned an unsupported audio type.");
    const storagePath = `${owner.id}/${recording.recording_id}.${extension}`;
    createdRecordings.push({
      id: recording.recording_id,
      userId: owner.id,
      owner,
      extension,
      storagePath,
    });
    assert.equal(recording.size_bytes, uploadedBytes.length);
    assert.ok(recording.duration_ms > 0);
    assert.equal(recording.content_type, previewDetails.type);
    assert.ok(uploadRequest.authorization?.startsWith("Bearer "));
    assert.ok(Number(uploadRequest.durationHeader) > 0);

    const listingResponse = await localFetch(new URL("/api/recordings", appUrl), {
      headers: { Authorization: uploadRequest.authorization },
    });
    assert.equal(listingResponse.status, 200);
    const listing = await listingResponse.json();
    assert.ok(
      listing.recordings.some(
        (item) =>
          item.recording_id === recording.recording_id &&
          item.size_bytes === uploadedBytes.length &&
          item.duration_ms > 0,
      ),
      "Recording metadata was not registered for its owner.",
    );

    const metadataUrl = new URL("/rest/v1/voice_recordings", supabaseUrl);
    metadataUrl.searchParams.set("id", `eq.${recording.recording_id}`);
    metadataUrl.searchParams.set(
      "select",
      "id,user_id,storage_path,content_type,file_size_bytes,duration_ms",
    );
    const metadataResponse = await localFetch(metadataUrl, {
      headers: {
        apikey: publishableKey,
        Authorization: uploadRequest.authorization,
      },
    });
    assert.equal(metadataResponse.status, 200);
    const metadataRows = await metadataResponse.json();
    assert.equal(metadataRows.length, 1, "Recording metadata row is missing.");
    assert.deepEqual(metadataRows[0], {
      id: recording.recording_id,
      user_id: owner.id,
      storage_path: storagePath,
      content_type: recording.content_type,
      file_size_bytes: uploadedBytes.length,
      duration_ms: recording.duration_ms,
    });
    const storageUrl = new URL(
      `/storage/v1/object/authenticated/voice-recordings/${storagePath
        .split("/")
        .map(encodeURIComponent)
        .join("/")}`,
      supabaseUrl,
    );
    const storedResponse = await localFetch(storageUrl, {
      headers: {
        apikey: publishableKey,
        Authorization: uploadRequest.authorization,
      },
    });
    assert.equal(storedResponse.status, 200, "Private Storage object was not retrievable by its owner.");
    const storedBytes = Buffer.from(await storedResponse.arrayBuffer());
    assert.equal(Buffer.compare(storedBytes, uploadedBytes), 0);

    const secureAudioResponse = await localFetch(
      new URL(`/api/recordings/${recording.recording_id}/audio`, appUrl),
      { headers: { Authorization: uploadRequest.authorization } },
    );
    assert.equal(secureAudioResponse.status, 200);
    const secureAudio = Buffer.from(await secureAudioResponse.arrayBuffer());
    assert.equal(Buffer.compare(secureAudio, uploadedBytes), 0);

    const foreignApiResponse = await localFetch(
      new URL(`/api/recordings/${recording.recording_id}/audio`, appUrl),
      { headers: { Authorization: `Bearer ${foreign.accessToken}` } },
    );
    assert.equal(foreignApiResponse.status, 404);
    const foreignStorageResponse = await localFetch(storageUrl, {
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${foreign.accessToken}`,
      },
    });
    assert.notEqual(
      foreignStorageResponse.status,
      200,
      "A second authenticated user retrieved private audio.",
    );

    const speechResponse = await speechResponsePromise;
    stage(`${mode.name}: Saaras response returned ${speechResponse.status()}`);
    const speech = await speechResponse.json();
    assert.ok(
      speechResponse.ok(),
      `Sarvam speech transcription failed (${speechResponse.status()}, ${speech.error ?? "unknown"}).`,
    );
    assert.equal(speech.audio_id, recording.recording_id);
    assert.equal(speech.model_name, "sarvam/saaras:v4");
    assert.ok(speech.original_transcript?.trim());
    assert.ok(speech.normalised_transcript?.trim());
    assert.match(speech.detected_language, /^en(?:-|$)/i);
    const match = phraseMatch(mode.expected, speech.original_transcript);
    assert.ok(
      match.ratio >= 0.6,
      `Sarvam transcript did not sufficiently match the synthetic spoken phrase (${match.matchingWordCount} matching words).`,
    );

    const translationResponse = await translationResponsePromise;
    stage(`${mode.name}: translation response returned ${translationResponse.status()}`);
    const translation = await translationResponse.json();
    assert.ok(
      translationResponse.ok(),
      `Sarvam translation failed (${translationResponse.status()}, ${translation.error ?? "unknown"}).`,
    );
    assert.ok(translation.translated_text?.trim());
    assert.notEqual(
      translation.translated_text.trim().toLowerCase(),
      speech.normalised_transcript.trim().toLowerCase(),
      "Translation did not change the transcript for the selected target language.",
    );
    assert.equal(structureRequestBody?.report_type, mode.name);
    assert.equal(structureRequestBody?.source_language_code, "en-IN");
    assert.equal(structureRequestBody?.target_language_code, "hi-IN");

    const structureResponse = await structureResponsePromise;
    stage(`${mode.name}: structuring response returned ${structureResponse.status()}`);
    const structured = await structureResponse.json();
    assert.ok(
      structureResponse.ok(),
      `Report structuring failed (${structureResponse.status()}, ${structured.error ?? "unknown"}).`,
    );
    assert.equal(structured.report_type, mode.name);
    if (mode.name === "knowledge") {
      assert.ok(
        structured.knowledge_report?.knowledge_title,
        "Knowledge mode did not return a Knowledge Report.",
      );
    } else {
      assert.ok(structured.title && structured.summary);
    }

    await page
      .getByRole("heading", {
        name: mode.name === "knowledge" ? "Review your Knowledge Report" : "Review your report",
      })
      .waitFor({ timeout: 30_000 });
    await page.waitForFunction(
      (original) => {
        const snapshot = JSON.parse(
          sessionStorage.getItem("rec-report-workflow") ?? "null",
        );
        return (
          snapshot?.stage === "review" &&
          snapshot.report?.originalTranscript === original &&
          snapshot.report?.report_type ===
            (location.search.includes("mode=knowledge") ? "knowledge" : "problem")
        );
      },
      speech.original_transcript,
      { timeout: 30_000 },
    );
    const initialTitle =
      mode.name === "knowledge"
        ? structured.knowledge_report.knowledge_title
        : structured.title;
    const editedTitle = `${initialTitle} QA review`;
    if (mode.name === "knowledge") {
      await page.locator("#knowledge-knowledge_title").fill(editedTitle);
    } else {
      await page.locator("#review-title").fill(editedTitle);
    }
    await page.waitForFunction(
      (title) => {
        const snapshot = JSON.parse(
          sessionStorage.getItem("rec-report-workflow") ?? "null",
        );
        return location.search.includes("mode=knowledge")
          ? snapshot?.report?.knowledge_report?.knowledge_title === title
          : snapshot?.report?.title === title;
      },
      editedTitle,
      { timeout: 30_000 },
    );
    const workflowSnapshot = await page.evaluate(() =>
      sessionStorage.getItem("rec-report-workflow"),
    );
    assert.ok(workflowSnapshot);
    const correction = await runVoiceCorrection(mode, owner, workflowSnapshot);
    const reportId = await page.evaluate(() => {
      const snapshot = JSON.parse(
        sessionStorage.getItem("rec-report-workflow") ?? "null",
      );
      return snapshot?.reportId ?? null;
    });
    assert.equal(reportId, null, "Draft was persisted before user confirmation.");

    await page.evaluate(() => {
      sessionStorage.removeItem("rec-report-workflow");
      sessionStorage.removeItem("rec-report-draft");
    });
    return {
      mode: mode.name,
      recording: "PASS",
      playback: "PASS",
      privateStorage: "PASS",
      ownerRetrieval: "PASS",
      crossUserDenied: "PASS",
      sarvam: "PASS",
      translation: "PASS",
      structuring: "PASS",
      review: "PASS",
      voiceCorrection: correction.correction,
      correctionField: correction.correctedField,
      matchedWords: match.matchingWordCount,
      audioBytes: recording.size_bytes,
      durationMs: recording.duration_ms,
      mimeType: recording.content_type,
    };
  } finally {
    await ownerContext?.close();
    await browser.close();
  }
}

async function removeExactRecording(recording) {
  assertUuid(recording.id, "Test recording ID");
  assertUuid(recording.userId, "Test recording owner ID");
  const deletedMetadata = runSql(
    `DELETE FROM public.voice_recordings WHERE id = '${recording.id}' AND user_id = '${recording.userId}' RETURNING id;`,
  );
  assert.equal(
    deletedMetadata,
    recording.id,
    "Could not delete the exact test recording metadata row.",
  );

  const contentType = runSql(
    `SELECT content_type FROM public.voice_recordings WHERE id = '${recording.id}' AND user_id = '${recording.userId}';`,
  );
  assert.equal(contentType, "", "Test metadata still exists after cleanup.");
  const storagePath = recording.storagePath;
  assert.equal(
    storagePath,
    `${recording.userId}/${recording.id}.${recording.extension}`,
    "Refusing to delete an unexpected Storage object path.",
  );
  const deleteResponse = await fetch(
    new URL("/storage/v1/object/voice-recordings", supabaseUrl),
    {
      method: "DELETE",
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${recording.owner.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prefixes: [storagePath] }),
    },
  );
  assert.ok(
    deleteResponse.ok,
    `Could not remove the exact test audio object (${deleteResponse.status}).`,
  );
  const verifyResponse = await fetch(
    new URL(
      `/storage/v1/object/authenticated/voice-recordings/${storagePath
        .split("/")
        .map(encodeURIComponent)
        .join("/")}`,
      supabaseUrl,
    ),
    {
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${recording.owner.accessToken}`,
      },
    },
  );
  assert.notEqual(verifyResponse.status, 200, "Test audio object still exists.");
}

function removeExactUser(user) {
  assertUuid(user.id, "Test user ID");
  assert.match(user.email, /^rec-browser-[0-9a-f-]+@example\.test$/i);
  const deleted = runSql(
    `DELETE FROM auth.users WHERE id = '${user.id}' AND email = '${user.email}' RETURNING id;`,
  );
  assert.equal(deleted, user.id, "Could not delete the exact test Auth user.");
  const remaining = runSql(
    `SELECT id FROM auth.users WHERE id = '${user.id}' AND email = '${user.email}';`,
  );
  assert.equal(remaining, "", "Test Auth user remains after cleanup.");
}

async function main() {
  const app = assertLoopback(appUrl, "Application URL");
  assertLoopback(supabaseUrl, "Supabase URL");
  assert.ok(publishableKey, "Local Supabase publishable key is required.");
  assert.ok(existsSync(chromePath), "Chrome executable was not found.");
  for (const mode of modes) {
    assert.ok(existsSync(mode.fixture), `Missing QA audio fixture: ${mode.name}.`);
    assert.ok(
      existsSync(mode.correctionFixture),
      `Missing correction QA audio fixture: ${mode.name}.`,
    );
  }
  assertQaDatabase();
  const appResponse = await localFetch(new URL("/speak", app));
  assert.equal(appResponse.status, 200, "Local application is unavailable.");
  const authResponse = await localFetch(
    new URL("/auth/v1/health", supabaseUrl),
    { headers: { apikey: publishableKey } },
  );
  assert.equal(authResponse.status, 200, "Local Supabase Auth is unavailable.");

  let workflowError = null;
  const correctionOnly = process.env.REC_BROWSER_CORRECTION_ONLY === "1";
  try {
    for (const mode of modes) {
      results.push(
        correctionOnly
          ? await runCorrectionOnly(mode)
          : await runWorkflow(mode),
      );
    }
  } catch (error) {
    workflowError = error;
  }

  const cleanupErrors = [];
  for (const recording of createdRecordings) {
    try {
      await removeExactRecording(recording);
    } catch (error) {
      cleanupErrors.push(`recording ${recording.id}: ${error.message}`);
    }
  }
  if (cleanupErrors.length === 0) {
    for (const user of createdUsers) {
      try {
        removeExactUser(user);
      } catch (error) {
        cleanupErrors.push(`user ${user.id}: ${error.message}`);
      }
    }
  }

  console.log("Physical microphone: NOT TESTED (virtual audio device used; human confirmation required).");
  for (const result of results) {
    if (correctionOnly) {
      console.log(
        `${result.mode}: correction-recording=${result.recording}, correction-transcription=${result.transcription}, voice-correction=${result.correction}(${result.correctedField})`,
      );
    } else {
      console.log(
        `${result.mode}: recording=${result.recording}, preview=${result.playback}, private-storage=${result.privateStorage}, owner-retrieval=${result.ownerRetrieval}, cross-user-denial=${result.crossUserDenied}, Saaras=${result.sarvam}, translation=${result.translation}, structuring=${result.structuring}, review=${result.review}, voice-correction=${result.voiceCorrection}(${result.correctionField}), bytes=${result.audioBytes}, duration_ms=${result.durationMs}, mime=${result.mimeType}, phrase_words=${result.matchedWords}`,
      );
    }
  }
  console.log(
    `${correctionOnly ? "Correction virtual microphone" : "Virtual microphone"}: ${results.length === modes.length ? "PASS" : "FAIL"}`,
  );
  console.log(
    `Test data cleanup: ${cleanupErrors.length === 0 ? "PASS" : "FAIL"} (${createdRecordings.length} recordings, ${createdUsers.length} accounts tracked).`,
  );
  if (cleanupErrors.length > 0) {
    for (const error of cleanupErrors) {
      console.error(error);
    }
  }
  if (workflowError) {
    throw workflowError;
  }
  assert.equal(
    results.length,
    modes.length,
    "Every selected report workflow must complete.",
  );
  assert.deepEqual(cleanupErrors, [], "Test data cleanup must complete.");
}

main().catch((error) => {
  console.error(`Browser voice pipeline failed: ${error.message}`);
  process.exitCode = 1;
});
