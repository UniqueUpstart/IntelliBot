import {
  Q1_OFFICIAL_JOINT_LIMITS,
  Q1_OFFICIAL_JOINT_NAMES,
} from './q1_official_config.js';
import {
  T1_OFFICIAL_JOINT_LIMITS,
  T1_OFFICIAL_JOINT_NAMES,
} from './t1_official_config.js';

export const TELEMETRY_PROTOCOL_VERSION = 2;

export const TELEMETRY_ROBOT_PROFILES = Object.freeze({
  q1: Object.freeze({
    label: 'Q1',
    jointNames: Q1_OFFICIAL_JOINT_NAMES,
    jointLimits: Q1_OFFICIAL_JOINT_LIMITS,
  }),
  t1: Object.freeze({
    label: 'T1',
    jointNames: T1_OFFICIAL_JOINT_NAMES,
    jointLimits: T1_OFFICIAL_JOINT_LIMITS,
  }),
});

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizeBms(value) {
  if (!value || !finite(value.soc)) return null;
  return {
    soc: Math.max(0, Math.min(100, value.soc)),
    charging: Boolean(value.charging),
    voltageMv: finite(value.voltageMv) ? value.voltageMv : 0,
    temperatureC: finite(value.temperatureC) ? value.temperatureC : 0,
  };
}

function normalizeImu(value) {
  if (!value) return null;
  const components = ['x', 'y', 'z', 'w'].map((name) => value[name]);
  if (!components.every(finite)) return null;
  const length = Math.hypot(...components);
  if (length < 1e-9) return null;
  return Object.fromEntries(
    ['x', 'y', 'z', 'w'].map((name) => [name, value[name] / length]),
  );
}

export function normalizeTelemetrySnapshot(
  raw,
  expectedModel = 'q1',
) {
  if (!raw || raw.type !== 'snapshot') {
    return {valid: false, reason: '消息类型不是 snapshot'};
  }
  if (raw.version !== TELEMETRY_PROTOCOL_VERSION) {
    return {
      valid: false,
      reason: `不支持遥测协议版本 ${raw.version ?? '(unknown)'}`,
    };
  }

  const robotModel = raw.robotModel;
  const profile = TELEMETRY_ROBOT_PROFILES[robotModel];
  if (!profile) {
    return {valid: false, reason: `不支持机器人型号 ${robotModel ?? '(unknown)'}`};
  }
  if (robotModel !== expectedModel) {
    const expectedLabel = TELEMETRY_ROBOT_PROFILES[expectedModel]?.label || expectedModel;
    return {
      valid: false,
      reason: `桥接服务上报 ${profile.label}，但当前选择的是 ${expectedLabel}`,
      robotModel,
    };
  }

  const quality = raw.stale === true
    ? 'stale'
    : ['ok', 'waiting', 'incomplete', 'stale'].includes(raw.quality)
      ? raw.quality
      : 'incomplete';
  if (quality !== 'ok') {
    const missing = Array.isArray(raw.missingJoints)
      ? raw.missingJoints.filter((name) => typeof name === 'string')
      : [];
    return {
      valid: false,
      waiting: quality === 'waiting',
      stale: quality === 'stale' || raw.stale === true,
      incomplete: quality === 'incomplete',
      reason: quality === 'waiting'
        ? `等待 ${profile.label} 关节、电池或 IMU 数据`
        : quality === 'stale'
          ? `${profile.label} 遥测数据已过期`
          : `${profile.label} 缺少 ${missing.length || '部分'} 个活动关节`,
      missingJoints: missing,
    };
  }

  const joints = {};
  const missingJoints = [];
  for (const name of profile.jointNames) {
    const value = raw.joints?.[name];
    if (!value || !finite(value.position)) {
      missingJoints.push(name);
      continue;
    }
    joints[name] = value.position;
  }
  if (missingJoints.length) {
    return {
      valid: false,
      incomplete: true,
      reason: `${profile.label} 缺少 ${missingJoints.length} 个活动关节`,
      missingJoints,
    };
  }

  const bms = normalizeBms(raw.bms);
  if (!bms) return {valid: false, reason: `${profile.label} 电池数据无效`};

  const imu = normalizeImu(raw.imu);
  if (raw.motionMode === 'low_level' && !imu) {
    return {valid: false, reason: '低层模式没有有效 IMU 数据'};
  }

  const outOfLimits = Object.entries(joints)
    .filter(([name, position]) => {
      const limits = profile.jointLimits[name];
      return limits && (position < limits[0] - 1e-6 || position > limits[1] + 1e-6);
    })
    .map(([name]) => name);

  return {
    valid: true,
    stale: false,
    robotModel,
    sequence: Number.isInteger(raw.sequence) ? raw.sequence : 0,
    sourceTimestampNs: Number.isFinite(raw.sourceTimestampNs)
      ? raw.sourceTimestampNs
      : 0,
    motionMode: raw.motionMode === 'low_level' ? 'low_level' : 'high_level',
    joints,
    imu,
    bms,
    outOfLimits,
    oldestAgeMs: finite(raw.oldestAgeMs) ? raw.oldestAgeMs : null,
  };
}

// ROS uses FLU (x-forward, y-left, z-up); Three.js uses x-right, y-up, z-forward.
export function rosImuQuaternionToThree(value) {
  const normalized = normalizeImu(value);
  if (!normalized) return null;
  const converted = {
    x: normalized.x,
    y: normalized.z,
    z: -normalized.y,
    w: normalized.w,
  };
  if (converted.w < 0) {
    converted.x *= -1;
    converted.y *= -1;
    converted.z *= -1;
    converted.w *= -1;
  }
  return converted;
}

export function motionModeLabel(mode) {
  return mode === 'low_level' ? '低层运控' : '高层运控';
}
