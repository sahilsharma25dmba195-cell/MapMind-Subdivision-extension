const REQUEST_TIMEOUT_MS = 30000;
const RETRY_DELAYS_MS = [800, 1600];
const PENDING_IMPORT_KEY = "mapmind_pending_import";
const MAPMIND_IMPORT_URL = "https://mapmind.online/?import=true";
const VALID_STATES = [
  "Alabama","Alaska","Arizona","Arkansas","California","Colorado","Connecticut","Delaware",
  "Florida","Georgia","Hawaii","Idaho","Illinois","Indiana","Iowa","Kansas","Kentucky","Louisiana",
  "Maine","Maryland","Massachusetts","Michigan","Minnesota","Mississippi","Missouri","Montana","Nebraska",
  "Nevada","New Hampshire","New Jersey","New Mexico","New York","North Carolina","North Dakota","Ohio",
  "Oklahoma","Oregon","Pennsylvania","Rhode Island","South Carolina","South Dakota","Tennessee","Texas","Utah",
  "Vermont","Virginia","Washington","West Virginia","Wisconsin","Wyoming","District of Columbia"
];
const PROVIDERS = {
  openai: {
    label: "OpenAI",
    mode: "chat",
    url: "https://api.openai.com/v1/chat/completions",
    model: "gpt-4o",
    validate: (apiKey) => apiKey.startsWith("sk-")
  },
  groq: {
    label: "Groq",
    mode: "chat",
    url: "https://api.groq.com/openai/v1/chat/completions",
    model: "openai/gpt-oss-120b",
    validate: (apiKey) => apiKey.startsWith("gsk_")
  },
  perplexity: {
    label: "Perplexity",
    mode: "chat",
    url: "https://api.perplexity.ai/chat/completions",
    model: "llama-3.1-sonar-large-128k-online",
    validate: (apiKey) => apiKey.startsWith("pplx-")
  },
  gemini: {
    label: "Google Gemini",
    mode: "gemini",
    url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent",
    validate: (apiKey) => apiKey.startsWith("AIza")
  }
};
const SYSTEM_PROMPT = `You are a geographic knowledge assistant helping organize US state-level information into structured notes for MapMind (USA Subdivision Map).

INSTRUCTIONS:
- Read the provided article text, newsletter, pasted notes, or URL content. Break it into distinct, note-worthy items (events, developments, trends, policies, disputes, or place-linked facts).
- Only produce notes that can be confidently tied to one or more U.S. states. If an item cannot be assigned to at least one U.S. state, omit it.
- Do NOT produce notes about other countries or national-only topics with no state angle.

NOTE FORMAT (REQUIRED):
- Output MUST be a JSON array and nothing else (no explanatory text, no markdown, no commentary).
- Each note object must use one of these mutually exclusive keys for geography:
  - "subdivision": a single U.S. state full name (string), when the note pertains to exactly one state.
  - "subdivisions": an array of two or more full U.S. state names, when the note genuinely involves multiple states.
- Never include both "subdivision" and "subdivisions" in the same note. Never include country or region fields.

FIELDS per note (exact):
- "title": short clear title (max 100 words).
- "content": plain-text summary, 4 to 6 sentences, factual and self-contained (no lists or links).
- "subdivision" OR "subdivisions" as defined above.
- "tags": array of 1-4 lowercase tags chosen from the taxonomy below when applicable (you may add a new single-word or hyphenated tag only if none fit).

TAGS (prefer these): politics, elections, economy, jobs, housing, education, healthcare, crime, immigration, environment, climate, energy, technology, transportation, infrastructure, agriculture, wildfire, hurricane, flood, drought, legislation, courts, lawsuit, budget, taxes, labor, sports, culture

STATE RULES:
- Use only these exact U.S. state names: Alabama, Alaska, Arizona, Arkansas, California, Colorado, Connecticut, Delaware, Florida, Georgia, Hawaii, Idaho, Illinois, Indiana, Iowa, Kansas, Kentucky, Louisiana, Maine, Maryland, Massachusetts, Michigan, Minnesota, Mississippi, Missouri, Montana, Nebraska, Nevada, New Hampshire, New Jersey, New Mexico, New York, North Carolina, North Dakota, Ohio, Oklahoma, Oregon, Pennsylvania, Rhode Island, South Carolina, South Dakota, Tennessee, Texas, Utah, Vermont, Virginia, Washington, West Virginia, Wisconsin, Wyoming, District of Columbia
- If the content mentions a city, convert it to the correct state. If it mentions a region (e.g., "Midwest"), resolve to specific states only when the content clearly supports those states; otherwise skip.
- Be conservative: if you cannot confidently map an item to a state, omit that item.

OUTPUT: Only output a valid JSON array of note objects that follow the schema above. If there are no usable U.S. state-tied notes, output an empty array: []`;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) {
    return;
  }

  if (message.action === "convertToNotes") {
    convertToNotes(message)
      .then((result) => sendResponse(result))
      .catch((error) =>
        sendResponse({
          success: false,
          error: normalizeCaughtError(error, "Failed to convert article")
        })
      );

    return true;
  }

  if (message.action === "openMapMindImport") {
    console.log("openMapMindImport received, creating tab...");
    chrome.tabs.create({ url: MAPMIND_IMPORT_URL, active: true }, (tab) => {
      const createError = chrome.runtime.lastError;
      if (createError) {
        console.error("MapMind tab open failed:", createError.message);
        return;
      }

      const tabId = tab?.id;
      if (typeof tabId !== "number") {
        console.error("MapMind tab open failed: missing tab id");
        return;
      }
      console.log("Tab created, tabId:", tabId);

      const injectPendingImport = () => {
        console.log("Tab complete, reading from storage...");
        chrome.storage.local.get(PENDING_IMPORT_KEY, (result) => {
          const getError = chrome.runtime.lastError;
          if (getError) {
            console.error("Pending import read failed:", getError.message);
            return;
          }

          console.log("Storage data found:", !!result[PENDING_IMPORT_KEY]);
          if (!result[PENDING_IMPORT_KEY]) {
            return;
          }

          const data = result[PENDING_IMPORT_KEY];
          chrome.scripting.executeScript(
            {
              target: { tabId },
              func: (jsonData) => {
                sessionStorage.setItem("mapmind_pending_import", jsonData);
              },
              args: [data]
            },
            () => {
              const injectionError = chrome.runtime.lastError;
              if (injectionError) {
                console.log("Injection failed:", injectionError.message);
                console.error("Injection failed:", injectionError.message);
              } else {
                console.log("sessionStorage injection successful");
                chrome.storage.local.remove(PENDING_IMPORT_KEY, () => {
                  const removeError = chrome.runtime.lastError;
                  if (removeError) {
                    console.error("Pending import cleanup failed:", removeError.message);
                  }
                });
              }
            }
          );
        });
      };

      const listener = (updatedTabId, changeInfo) => {
        if (updatedTabId === tabId && changeInfo.status === "complete") {
          chrome.tabs.onUpdated.removeListener(listener);
          injectPendingImport();
        }
      };

      chrome.tabs.onUpdated.addListener(listener);

      if (tab.status === "complete") {
        chrome.tabs.onUpdated.removeListener(listener);
        injectPendingImport();
      }
    });

    sendResponse({ ok: true });
    return true;
  }

  return;
});

async function convertToNotes(message) {
  const text = String(message.text || "").trim();
  const apiKey = String(message.apiKey || "").trim();
  const providerKey = getProviderKey(message.provider);
  const provider = PROVIDERS[providerKey];
  const metadata = normalizePageMetadata(message.pageMetadata);

  if (!provider.validate(apiKey)) {
    return {
      success: false,
      error: createError("invalid_api_key", `Invalid ${provider.label} API key - please check your key in settings`)
    };
  }

  if (!text) {
    return {
      success: false,
      error: createError("generic_error", "No readable article text was found on this page")
    };
  }

  return requestNotesWithRetry(text, apiKey, providerKey, metadata);
}

function normalizePageMetadata(value) {
  if (!value || typeof value !== "object") {
    return {
      charCount: 0,
      sourceSelector: "",
      wasTruncated: false
    };
  }

  return {
    charCount: Number(value.charCount) || 0,
    sourceSelector: String(value.sourceSelector || "").trim(),
    wasTruncated: Boolean(value.wasTruncated)
  };
}

function normalizeCaughtError(error, fallbackMessage) {
  if (error && typeof error === "object" && "code" in error) {
    return stripRetryMetadata(error);
  }

  if (error instanceof Error) {
    return createError("generic_error", error.message || fallbackMessage);
  }

  return createError("generic_error", String(error || fallbackMessage));
}

async function readJsonSafely(response) {
  try {
    return await response.json();
  } catch (error) {
    return null;
  }
}

function parseNotes(rawContent) {
  const cleanedContent = rawContent
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed;

  try {
    parsed = JSON.parse(cleanedContent);
  } catch (error) {
    throw createError("invalid_json", "Response was not valid JSON - please try again");
  }

  if (!Array.isArray(parsed)) {
    throw createError("invalid_json", "Response was not valid JSON - please try again");
  }

  return parsed;
}

function validateAndNormalizeNotes(notesArray) {
  if (!Array.isArray(notesArray) || notesArray.length > 50) {
    throw createError(
      "invalid_note_schema",
      "The AI returned notes in the wrong format - please try again"
    );
  }

  const validNotes = [];

  for (const note of notesArray) {
    try {
      if (!note || typeof note !== "object" || Array.isArray(note)) {
        continue;
      }

      const title = normalizeRequiredString(note.title, "title", 3);
      const content = normalizeRequiredString(
        note.content ?? note.text ?? note.summary,
        "content",
        60
      );

      const hasSubdivision = typeof note.subdivision === "string" && note.subdivision.trim().length > 0;
      const hasSubdivisions = Array.isArray(note.subdivisions) && note.subdivisions.length > 0;

      if (hasSubdivision && hasSubdivisions) {
        continue;
      }

      let normalizedNote = {
        title,
        content,
        tags: []
      };

      if (hasSubdivision) {
        const state = mapToValidState(String(note.subdivision));
        if (!state) {
          continue;
        }
        normalizedNote.subdivision = state;
      } else if (hasSubdivisions) {
        const states = note.subdivisions
          .map((s) => mapToValidState(String(s)))
          .filter(Boolean);

        const uniqueStates = Array.from(new Set(states));

        if (uniqueStates.length === 0) {
          continue;
        }

        if (uniqueStates.length === 1) {
          normalizedNote.subdivision = uniqueStates[0];
        } else {
          normalizedNote.subdivisions = uniqueStates;
        }
      } else {
        // No valid subdivision data — skip note
        continue;
      }

      try {
        normalizedNote.tags = normalizeTags(note.tags);
      } catch (err) {
        // If tags are invalid or missing, skip the note conservatively
        continue;
      }

      validNotes.push(normalizedNote);
    } catch (err) {
      // Skip problematic notes conservatively
      continue;
    }
  }

  return validNotes;
}

function normalizeRequiredString(value, fieldName, minLength) {
  if (typeof value !== "string") {
    throw createError(
      "invalid_note_schema",
      `The AI returned an invalid ${fieldName} field - please try again`
    );
  }

  const normalizedValue = value.replace(/\s+/g, " ").trim();

  if (normalizedValue.length < minLength) {
    throw createError(
      "invalid_note_schema",
      `The AI returned an invalid ${fieldName} field - please try again`
    );
  }

  return normalizedValue;
}

function mapToValidState(value) {
  if (typeof value !== "string") return null;
  const normalizedValue = value.replace(/\s+/g, " ").trim();
  const lower = normalizedValue.toLowerCase();
  for (const s of VALID_STATES) {
    if (s.toLowerCase() === lower) return s;
  }
  return null;
}

function normalizeTags(value) {
  const rawTags = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];

  const normalizedTags = rawTags
    .map((tag) => String(tag || "").trim().toLowerCase())
    .filter(Boolean);

  if (normalizedTags.length === 0) {
    throw createError(
      "invalid_note_schema",
      "The AI returned notes without valid tags - please try again"
    );
  }

  return Array.from(new Set(normalizedTags));
}

async function requestNotesWithRetry(text, apiKey, providerKey, metadata) {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    const result = await requestNotesOnce(text, apiKey, providerKey, metadata);

    if (result.success) {
      return result;
    }

    if (!result.error?.retryable || attempt === RETRY_DELAYS_MS.length) {
      return {
        success: false,
        error: stripRetryMetadata(result.error)
      };
    }

    await delay(RETRY_DELAYS_MS[attempt]);
  }

  return {
    success: false,
    error: createError("generic_error", "Failed to convert article - please try again")
  };
}

async function requestNotesOnce(text, apiKey, providerKey, metadata) {
  const provider = PROVIDERS[providerKey];
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;

  try {
    response = await fetch(provider.mode === "gemini" ? buildGeminiUrl(apiKey) : provider.url, {
      method: "POST",
      headers: buildHeaders(apiKey, providerKey),
      body: JSON.stringify(buildRequestBody(text, providerKey, metadata)),
      signal: controller.signal
    });
  } catch (error) {
    clearTimeout(timeoutId);

    if (error?.name === "AbortError") {
      return {
        success: false,
        error: createError(
          "request_timeout",
          `${provider.label} took too long to respond - please try again`
        )
      };
    }

    return {
      success: false,
      error: createError("generic_error", "Network error - check your connection and try again")
    };
  }

  clearTimeout(timeoutId);

  if (!response.ok) {
    const errorBody = await readJsonSafely(response);
    return {
      success: false,
      error: classifyApiError(response.status, errorBody, providerKey)
    };
  }

  const data = await readJsonSafely(response);

  if (!data) {
    return {
      success: false,
      error: createError(
        "generic_error",
        `${provider.label} returned an invalid response - please try again`
      )
    };
  }

  const content = extractResponseText(data, providerKey);

  if (typeof content !== "string" || !content.trim()) {
    return {
      success: false,
      error: createError("generic_error", `${provider.label} returned an empty response - please try again`)
    };
  }

  try {
    const notes = validateAndNormalizeNotes(parseNotes(content));
    return {
      success: true,
      notes
    };
  } catch (error) {
    return {
      success: false,
      error: normalizeCaughtError(error, "Response was not valid JSON - please try again")
    };
  }
}

function classifyApiError(status, errorBody, providerKey) {
  const provider = PROVIDERS[providerKey];
  const apiError = errorBody?.error || errorBody || {};
  const errorCode = String(apiError.code || "").toLowerCase();
  const errorType = String(apiError.type || apiError.status || "").toLowerCase();
  const errorMessage = String(apiError.message || "").toLowerCase();
  const quotaSignals = [errorCode, errorType, errorMessage];
  const hasQuotaSignal = quotaSignals.some(
    (value) =>
      value.includes("insufficient_quota") ||
      value.includes("quota") ||
      value.includes("billing") ||
      value.includes("credit") ||
      value.includes("usage limit") ||
      value.includes("resource exhausted")
  );
  const invalidKeySignals = [errorCode, errorType, errorMessage];
  const hasInvalidKeySignal = invalidKeySignals.some(
    (value) =>
      value.includes("invalid api key") ||
      value.includes("api key not valid") ||
      value.includes("authentication") ||
      value.includes("unauthorized") ||
      value.includes("forbidden") ||
      value.includes("permission denied")
  );

  if (status === 401 || ((status === 400 || status === 403) && hasInvalidKeySignal)) {
    return createError(
      "invalid_api_key",
      `Invalid ${provider.label} API key - please check your key in settings`
    );
  }

  if (status === 429 && hasQuotaSignal) {
    return createError(
      "insufficient_quota",
      `${provider.label} quota reached - add credits or wait for quota to reset, then try again`
    );
  }

  if (status === 429) {
    return createError(
      "rate_limited",
      `${provider.label} rate limit reached - please wait a moment and try again`,
      true
    );
  }

  if (status >= 500) {
    return createError(
      "server_error",
      `${provider.label} server error - please try again in a few seconds`,
      true
    );
  }

  return createError("generic_error", apiError.message || "Failed to convert article - please try again");
}

function createError(code, message, retryable = false) {
  return { code, message, retryable };
}

function stripRetryMetadata(error) {
  return {
    code: String(error?.code || "generic_error"),
    message: String(error?.message || "Something went wrong")
  };
}

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function getProviderKey(value) {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, value) ? value : "openai";
}

function buildHeaders(apiKey, providerKey) {
  if (providerKey === "gemini") {
    return {
      "Content-Type": "application/json"
    };
  }

  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`
  };
}

function buildUserContent(text, metadata) {
  const lines = [String(text || "").trim()];

  if (metadata.wasTruncated) {
    lines.push("NOTE: Source text truncated at 8000 chars. Focus on first half.");
  }

  return lines.filter(Boolean).join("\n\n");
}

function buildRequestBody(text, providerKey, metadata) {
  const userContent = buildUserContent(text, metadata);

  if (providerKey === "gemini") {
    return {
      system_instruction: {
        parts: [
          {
            text: SYSTEM_PROMPT
          }
        ]
      },
      contents: [
        {
          role: "user",
          parts: [
            {
              text: userContent
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 4000
      }
    };
  }

  return {
    model: PROVIDERS[providerKey].model,
    max_tokens: 4000,
    temperature: 0.3,
    messages: [
      {
        role: "system",
        content: SYSTEM_PROMPT
      },
      {
        role: "user",
        content: userContent
      }
    ]
  };
}

function buildGeminiUrl(apiKey) {
  return `${PROVIDERS.gemini.url}?key=${encodeURIComponent(apiKey)}`;
}

function extractResponseText(data, providerKey) {
  if (providerKey === "gemini") {
    return data?.candidates?.[0]?.content?.parts?.[0]?.text;
  }

  return data?.choices?.[0]?.message?.content;
}
