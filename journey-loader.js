/**
 * journey-loader.js
 * Fetches, validates, and exposes journey.json data.
 * Schema validation catches malformed data before it reaches the state machine.
 */

const SCHEMA_VERSION = "1.0";

const REQUIRED_JOURNEY_FIELDS = [
  "id", "name", "description", "target_state",
  "pattern", "intensity_scaling",
  "micro_duration_mins", "full_duration_mins",
  "visual", "audio"
];

const REQUIRED_PATTERN_FIELDS = ["inhale", "hold_in", "exhale", "hold_out"];
const REQUIRED_INTENSITY_FIELDS = ["mild", "moderate", "acute"];
const REQUIRED_VISUAL_FIELDS = ["landscape", "time_of_day_start", "time_of_day_end"];
const REQUIRED_AUDIO_FIELDS = ["drone_pitch_start_hz", "drone_pitch_end_hz", "ambient_layers"];

const REQUIRED_MOOD_MAP_FIELDS = ["states", "chains"];
const REQUIRED_STATE_FIELDS = ["id", "label", "valence", "arousal"];
const REQUIRED_CHAIN_FIELDS = ["from", "to", "journey_sequence"];

class JourneyLoader {
  constructor() {
    this._data = null;
    this._journeyMap = null;
    this._errors = [];
  }

  async load(dataPath = "./data/journey.json") {
    this._errors = [];

    let raw;
    try {
      const response = await fetch(dataPath);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} — could not fetch ${dataPath}`);
      }
      raw = await response.json();
    } catch (err) {
      throw new Error(`JourneyLoader: Failed to load data — ${err.message}`);
    }

    this._validate(raw);

    if (this._errors.length > 0) {
      const summary = this._errors.join("\n  ");
      throw new Error(`JourneyLoader: Schema validation failed:\n  ${summary}`);
    }

    this._data = raw;
    this._journeyMap = new Map(raw.journeys.map(j => [j.id, j]));

    console.log(
      `[JourneyLoader] Loaded ${raw.journeys.length} journeys (schema v${raw.schema_version}):`
    );
    raw.journeys.forEach(j => {
      const cycleTime = j.pattern.inhale + j.pattern.hold_in + j.pattern.exhale + j.pattern.hold_out;
      console.log(
        `  ✓ ${j.id} (${j.name}) — ${cycleTime}s cycle — ` +
        `micro: ${j.micro_duration_mins}min / full: ${j.full_duration_mins}min`
      );
    });
    console.log(
      `[JourneyLoader] Mood map: ${raw.mood_map.states.length} states, ` +
      `${raw.mood_map.chains.length} chains`
    );

    return this;
  }

  getJourney(id) {
    if (!this._journeyMap) throw new Error("JourneyLoader: data not loaded");
    const journey = this._journeyMap.get(id);
    if (!journey) throw new Error(`JourneyLoader: unknown journey id "${id}"`);
    return journey;
  }

  getAllJourneys() {
    if (!this._data) throw new Error("JourneyLoader: data not loaded");
    return this._data.journeys;
  }

  getMoodMap() {
    if (!this._data) throw new Error("JourneyLoader: data not loaded");
    return this._data.mood_map;
  }

  getChain(fromStateId, toStateId) {
    if (!this._data) throw new Error("JourneyLoader: data not loaded");
    const chain = this._data.mood_map.chains.find(
      c => c.from === fromStateId && c.to === toStateId
    );
    return chain || null;
  }

  getScaledPattern(journeyId, intensity = "moderate") {
    const journey = this.getJourney(journeyId);
    const scale = journey.intensity_scaling[intensity];
    if (scale === undefined) {
      throw new Error(`JourneyLoader: unknown intensity "${intensity}"`);
    }
    const p = journey.pattern;
    return {
      inhale:    _round(p.inhale    * scale),
      hold_in:   _round(p.hold_in   * scale),
      exhale:    _round(p.exhale    * scale),
      hold_out:  _round(p.hold_out  * scale),
    };
  }

  // ─── Validation ─────────────────────────────────────────────────────────────

  _validate(data) {
    if (!data || typeof data !== "object") {
      this._errors.push("Root: not an object");
      return;
    }

    if (data.schema_version !== SCHEMA_VERSION) {
      this._errors.push(
        `Root: schema_version "${data.schema_version}" — expected "${SCHEMA_VERSION}"`
      );
    }

    if (!Array.isArray(data.journeys) || data.journeys.length === 0) {
      this._errors.push("Root: journeys must be a non-empty array");
    } else {
      data.journeys.forEach((j, i) => this._validateJourney(j, i));
    }

    if (!data.mood_map || typeof data.mood_map !== "object") {
      this._errors.push("Root: mood_map missing or not an object");
    } else {
      this._validateMoodMap(data.mood_map, data.journeys || []);
    }
  }

  _validateJourney(j, index) {
    const ctx = `journeys[${index}]${j.id ? ` (${j.id})` : ""}`;

    REQUIRED_JOURNEY_FIELDS.forEach(field => {
      if (j[field] === undefined) {
        this._errors.push(`${ctx}: missing required field "${field}"`);
      }
    });

    if (j.pattern) {
      REQUIRED_PATTERN_FIELDS.forEach(field => {
        if (typeof j.pattern[field] !== "number") {
          this._errors.push(`${ctx}.pattern.${field}: must be a number`);
        }
      });
      const totalSecs = REQUIRED_PATTERN_FIELDS.reduce((s, f) => s + (j.pattern[f] || 0), 0);
      if (totalSecs === 0) {
        this._errors.push(`${ctx}.pattern: all phases are 0 — no breath cycle`);
      }
      if (j.pattern.inhale <= 0) {
        this._errors.push(`${ctx}.pattern.inhale: must be > 0 (all journeys start on inhale)`);
      }
    }

    if (j.intensity_scaling) {
      REQUIRED_INTENSITY_FIELDS.forEach(level => {
        const val = j.intensity_scaling[level];
        if (typeof val !== "number" || val <= 0) {
          this._errors.push(`${ctx}.intensity_scaling.${level}: must be a positive number`);
        }
      });
    }

    if (j.visual) {
      REQUIRED_VISUAL_FIELDS.forEach(field => {
        if (!j.visual[field]) {
          this._errors.push(`${ctx}.visual.${field}: missing`);
        }
      });
    }

    if (j.audio) {
      REQUIRED_AUDIO_FIELDS.forEach(field => {
        if (j.audio[field] === undefined) {
          this._errors.push(`${ctx}.audio.${field}: missing`);
        }
      });
      if (!Array.isArray(j.audio.ambient_layers)) {
        this._errors.push(`${ctx}.audio.ambient_layers: must be an array`);
      }
    }
  }

  _validateMoodMap(map, journeys) {
    const ctx = "mood_map";
    const journeyIds = new Set((journeys || []).map(j => j.id));
    const stateIds = new Set();

    if (!Array.isArray(map.states)) {
      this._errors.push(`${ctx}.states: must be an array`);
    } else {
      map.states.forEach((s, i) => {
        REQUIRED_STATE_FIELDS.forEach(field => {
          if (!s[field]) this._errors.push(`${ctx}.states[${i}].${field}: missing`);
        });
        if (s.id) stateIds.add(s.id);
      });
    }

    if (!Array.isArray(map.chains)) {
      this._errors.push(`${ctx}.chains: must be an array`);
    } else {
      map.chains.forEach((c, i) => {
        REQUIRED_CHAIN_FIELDS.forEach(field => {
          if (!c[field]) this._errors.push(`${ctx}.chains[${i}].${field}: missing`);
        });
        if (c.from && !stateIds.has(c.from)) {
          this._errors.push(`${ctx}.chains[${i}].from: "${c.from}" not in mood_map.states`);
        }
        if (c.to && !stateIds.has(c.to)) {
          this._errors.push(`${ctx}.chains[${i}].to: "${c.to}" not in mood_map.states`);
        }
        if (Array.isArray(c.journey_sequence)) {
          c.journey_sequence.forEach(jid => {
            if (!journeyIds.has(jid)) {
              this._errors.push(
                `${ctx}.chains[${i}].journey_sequence: "${jid}" not in journeys`
              );
            }
          });
        }
      });
    }
  }
}

function _round(n) {
  return Math.round(n * 100) / 100;
}

export { JourneyLoader };
