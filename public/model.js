import { DEFAULT_SETTINGS } from './planner.js';
import { focusElapsed, MINUTE, sessionElapsed, sessionPhases } from './session.js';

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function text(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function number(value, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function timestamp(value, fallback = null) {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function checkpoints(values) {
  if (!Array.isArray(values)) return [];
  return values.map(value => {
    const item = typeof value === 'string' ? { title: value } : object(value);
    return {
      id: text(item.id) || crypto.randomUUID(),
      title: text(item.title).trim(),
      done: item.done === true,
      completedAt: timestamp(item.completedAt),
    };
  }).filter(item => item.title);
}

function taskFrom(value, now) {
  const task = object(value);
  const minutes = number(task.minutes, DEFAULT_SETTINGS.focusMinutes, 1);
  const completedMinutes = number(task.completedMinutes, 0);
  const criteria = text(task.criteria);
  const createdAt = timestamp(task.createdAt, now);
  const revisions = Array.isArray(task.purposeHistory) ? task.purposeHistory : [];
  if (!criteria) {
    /* Fallback: use purpose or title as goal */
    criteria = '';
  }
  
  // Backward compatibility: preserve old goal field while adding new purpose field
  const oldGoal = text(task.goal);
  const newPurpose = typeof task.purpose === 'string' ? task.purpose.trim() : '';
  
  return {
    ...task,
    id: text(task.id) || crypto.randomUUID(),
    title: text(task.title, 'Untitled task'),
    minutes,
    completedMinutes,
    remainingMinutes: done ? 0 : number(task.remainingMinutes, Math.max(0, minutes - completedMinutes)),
    done,
    // New field: purpose (what this task should achieve)
    purpose: newPurpose || oldGoal, 
    // Old field for backward compatibility during migration
    goal: oldGoal,
    criteria,
    criteriaHistory,
    checkpoints: checkpoints(task.checkpoints),
    createdAt,
  };
}

function historyEntry(value, now) {
  const item = object(value);
  return {
    ...item,
    id: text(item.id) || crypto.randomUUID(),
    taskId: text(item.taskId),
    title: text(item.title, 'Untitled task'),
    startedAt: timestamp(item.startedAt, now),
    endedAt: timestamp(item.endedAt, now),
    focusMinutes: number(item.focusMinutes, 0),
    plannedMinutes: number(item.plannedMinutes, 0),
    interruptions: Math.floor(number(item.interruptions, 0)),
    reviewedAt: timestamp(item.reviewedAt),
    notes: text(item.notes),
    quality: Number.isInteger(item.quality) && item.quality >= 1 && item.quality <= 5 ? item.quality : null,
    outcome: typeof item.outcome === 'string' ? item.outcome : null,
    // Backward compatibility for history entries
    purpose: text(item.purpose),
    goal: text(item.goal),
    criteria: text(item.criteria),
    checkpoints: checkpoints(item.checkpoints),
  };
}

function validSession(value, tasks, now) {
  if (!value || typeof value !== 'object') return null;
  const session = object(value);
  const task = tasks.find(item => item.id === session.taskId);
  if (!task || !Number.isFinite(session.minutes) || session.minutes <= 0) return null;
  const startedAt = timestamp(session.startedAt, now);
  return {
    ...session,
    id: text(session.id) || 'session-' + startedAt,
    taskId: task.id,
    title: text(session.title, task.title),
    minutes: number(session.minutes, 40, 1, 90),
    recovery: number(session.recovery, 0, 0, 5),
    startedAt,
    elapsed: number(session.elapsed, 0),
    runningSince: session.runningSince === null ? null : timestamp(session.runningSince, now),
    interruptions: Math.floor(number(session.interruptions, 0)),
  };
}

function taskMinutesRemaining(task) {
  if (task.done === true) return 0;
  if (Number.isFinite(task.remainingMinutes)) return Math.max(0, Math.ceil(task.remainingMinutes));
  return Math.max(0, wholeMinutes(task.minutes) - wholeMinutes(task.completedMinutes));
}

function finishSession(state, now = Date.now()) {
  const session = state.session;
  if (!session) return null;
  const existing = state.history.find(entry => entry.id === session.id);
  state.session = null;
  if (existing) return existing;

  const phases = sessionPhases(session.minutes, session.recovery);
  const elapsed = sessionElapsed(session, now);
  const focusMinutes = focusElapsed(phases, elapsed) / MINUTE;
  const task = state.tasks.find(item => item.id === session.taskId);
  const entry = historyEntry({
    id: session.id,
    taskId: session.taskId,
    title: session.title,
    startedAt: session.startedAt,
    endedAt: now,
    focusMinutes,
    plannedMinutes: session.minutes,
    interruptions: session.interruptions,
    // Prefer purpose if available, fall back to goal (backward compatibility)
    purpose: session.purpose ?? task?.purpose ?? session.goal ?? task?.goal ?? '',
    goal: session.goal ?? task?.goal ?? '',
    criteria: session.criteria ?? task?.criteria,
    checkpoints: session.checkpoints ?? task?.checkpoints,
  }, now);
  if (task) {
    task.completedMinutes += focusMinutes;
    task.remainingMinutes = Math.max(0, task.remainingMinutes - focusMinutes);
  }
  state.history.push(entry);
  return entry;
}

function wholeMinutes(value) {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

export function createTask({ title, minutes, purpose, criteria = '', checkpoints: titles = [] }, now = Date.now()) {
  return taskFrom({
    id: crypto.randomUUID(),
    title: title.trim(),
    minutes,
    completedMinutes: 0,
    remainingMinutes: minutes,
    done: false,
    purpose: typeof purpose === 'string' && purpose.trim() ? purpose.trim() : title.trim(),
    goal: null, // New tasks use purpose directly
    criteria: criteria.trim(),
    checkpoints: titles,
    createdAt: now,
  }, now);
}

export function reviseTask(task, edits, now = Date.now()) {
  const next = { ...task };
  if (typeof edits.title === 'string' && edits.title.trim()) next.title = edits.title.trim();
  if (Number.isFinite(edits.remainingMinutes)) {
    next.remainingMinutes = Math.max(0, edits.remainingMinutes);
  }
  // Update purpose if provided; preserve old goal for backward compatibility
  if ('purpose' in edits && typeof edits.purpose === 'string') {
    next.purpose = edits.purpose.trim();
  } else if ('goal' in edits && typeof edits.goal === 'string') {
    /* Allow updates via old field name during transition */
    next.purpose = edits.goal;
  }
  // Update criteria history when criteria changes
  if (typeof edits.criteria === 'string' && edits.criteria.trim() !== task.criteria) {
    next.criteria = edits.criteria.trim();
    next.criteriaHistory = [...task.criteriaHistory, { at: now, text: next.criteria }];
  }
  return next;
}

export function migrateState(raw, now = Date.now()) {
  const state = object(raw);
  // Ensure version field exists for migration tracking  
  if (!state.version) state.version = raw?.version || 2;
  return {
    ...state,
    version: 3,
  };
}
