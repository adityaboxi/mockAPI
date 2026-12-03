// src/socket.js
import { io } from 'socket.io-client';

// Resolve socket URL safely (supports absolute URLs, relative paths, or Vite env fallbacks)
const getSocketUrl = () => {
  const envUrl = import.meta.env.VITE_SOCKET_URL || import.meta.env.VITE_API_BASE_URL;
  if (envUrl && typeof envUrl === 'string') {
    return envUrl.replace(/\/+$/, ''); // Remove trailing slashes
  }
  if (typeof window !== 'undefined' && window.location) {
    return window.location.origin;
  }
  return 'http://localhost:8081';
};

const SOCKET_URL = getSocketUrl();

// Prevent multiple socket instances during React / Vite Hot Module Replacement
const globalScope = typeof window !== 'undefined' ? window : globalThis;

export const socket =
  globalScope.__MOCKAPI_SOCKET_INSTANCE__ ||
  io(SOCKET_URL, {
    withCredentials: true,
    transports: ['websocket', 'polling'],
    upgrade: true,
    rememberUpgrade: true,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    reconnectionAttempts: Infinity,
    timeout: 10000,
    autoConnect: true,
    forceNew: false,
    // Dynamic token injection on every connection / reconnect handshake
    auth: (cb) => {
      let token = null;
      try {
        if (typeof window !== 'undefined') {
          token = localStorage.getItem('auth_token');
        }
      } catch (_) {}
      cb({ token });
    },
  });

if (process.env.NODE_ENV !== 'production') {
  globalScope.__MOCKAPI_SOCKET_INSTANCE__ = socket;
}

// ─── Ref-counted room & project subscriptions (prevents duplicate joins & stale rooms on reconnect) ──
const activeRooms = globalScope.__MOCKAPI_ACTIVE_ROOMS__ || new Map();
const activeProjects = globalScope.__MOCKAPI_ACTIVE_PROJECTS__ || new Map();
if (process.env.NODE_ENV !== 'production') {
  globalScope.__MOCKAPI_ACTIVE_ROOMS__ = activeRooms;
  globalScope.__MOCKAPI_ACTIVE_PROJECTS__ = activeProjects;
}

export function acquireRoom(roomName) {
  if (!roomName || typeof roomName !== 'string') return;
  const count = activeRooms.get(roomName) || 0;
  activeRooms.set(roomName, count + 1);
  if (count === 0 && socket.connected) {
    socket.emit('join_room', roomName);
  }
}

export function releaseRoom(roomName) {
  if (!roomName || typeof roomName !== 'string') return;
  const count = activeRooms.get(roomName) || 0;
  if (count <= 1) {
    activeRooms.delete(roomName);
    if (socket.connected) {
      socket.emit('leave_room', roomName);
    }
  } else {
    activeRooms.set(roomName, count - 1);
  }
}

export function acquireProject(projectId) {
  if (!projectId || typeof projectId !== 'string') return;
  const count = activeProjects.get(projectId) || 0;
  activeProjects.set(projectId, count + 1);
  if (count === 0 && socket.connected) {
    socket.emit('join_project', projectId);
  }
}

export function releaseProject(projectId) {
  if (!projectId || typeof projectId !== 'string') return;
  const count = activeProjects.get(projectId) || 0;
  if (count <= 1) {
    activeProjects.delete(projectId);
    if (socket.connected) {
      socket.emit('leave_project', projectId);
    }
  } else {
    activeProjects.set(projectId, count - 1);
  }
}

function rejoinAllRooms() {
  for (const roomName of activeRooms.keys()) {
    socket.emit('join_room', roomName);
  }
  for (const projectId of activeProjects.keys()) {
    socket.emit('join_project', projectId);
  }
}

// Ensure lifecycle listeners are attached once per singleton socket
if (!socket.__mockapiLifecycleAttached) {
  socket.__mockapiLifecycleAttached = true;

  socket.on('connect', () => {
    rejoinAllRooms();
    if (process.env.NODE_ENV !== 'production') {
      console.log('[Socket] Connected to server:', socket.id);
    }
  });

  socket.on('disconnect', (reason) => {
    if (process.env.NODE_ENV !== 'production') {
      console.warn('[Socket] Disconnected. Reason:', reason);
    }
    if (reason === 'io server disconnect') {
      socket.connect();
    }
  });

  socket.on('connect_error', (err) => {
    if (process.env.NODE_ENV !== 'production') {
      console.error('[Socket] Connection error:', err.message);
    }
  });
}

export default socket;
