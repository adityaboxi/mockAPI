// src/components/MainContent.jsx
import React, { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useTheme } from "../context/ThemeContext";
import { useProject } from "../context/ProjectContext";
import { useApiVersion } from "../context/ApiVersionContext";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import UrlBuilder from "./maincomponentmemo/UrlBuilder";
import PathParamsSection from "./maincomponentmemo/PathParamsSection";
import QueryParamsSection from "./maincomponentmemo/QueryParamsSection";
import RequestResponsePanels from "./maincomponentmemo/RequestResponsePanels";
import Authtokenetc from "./maincomponentmemo/Authtokenetc";
import CodeExportModal from "./CodeExportModal";
import MockTesterModal from "./MockTesterModal";
import { socket, acquireRoom, releaseRoom } from "../socket";
import { apiClient } from "../services/apiClient";

const UPDATE_API_URL = import.meta.env.VITE_API_URL_UPDATE_API || '/api/update-api';
const ADD_API_URL = import.meta.env.VITE_API_URL_ADD_API || '/api/add-api';
const ASK_AI_URL = import.meta.env.VITE_API_URL_ASK_AI || '/api/ask-ai';
const REVERSE_AI_URL = import.meta.env.VITE_API_URL_REVERSE_AI || '/api/reverse-ai';
const OTP_TIMER = parseInt(import.meta.env.VITE_OTP_TIMER) || 120;
const MOCK_API_BASE_URL = import.meta.env.VITE_MOCK_API_BASE_URL || 'http://localhost:8081';

function MainContent() {
  const { theme } = useTheme();
  const { currentProject } = useProject();
  const { currentVersionData, loadVersion, clearVersion } = useApiVersion();
  const { user } = useAuth();
  const { showSuccess, showError, showWarning, showInfo } = useToast();
  const [reverseTimer, setReverseTimer] = useState(0);
  const timerRef = useRef(null);

  const isWhiteTheme = theme === 'white';
  const w = isWhiteTheme;

  // Modals state
  const [isCodeExportOpen, setIsCodeExportOpen] = useState(false);
  const [isTesterOpen, setIsTesterOpen] = useState(false);

  // Core Endpoint state
  const [protocol, setProtocol] = useState('http');
  const [method, setMethod] = useState('GET');
  const [urlPath, setUrlPath] = useState('');
  const [pathParams, setPathParams] = useState([]);
  const [queryParams, setQueryParams] = useState([]);
  const [showPathParamInput, setShowPathParamInput] = useState(false);
  const [showQueryParamInput, setShowQueryParamInput] = useState(false);
  const [newPathKey, setNewPathKey] = useState('');
  const [newPathValue, setNewPathValue] = useState('');
  const [newQueryKey, setNewQueryKey] = useState('');
  const [newQueryValue, setNewQueryValue] = useState('');
  const [copied, setCopied] = useState(false);
  const [requestBody, setRequestBody] = useState('');
  const [responseBody, setResponseBody] = useState('');
  const [geminiInput, setGeminiInput] = useState('');
  const [includeAIResponse, setIncludeAIResponse] = useState(true);
  const [updateStatus, setUpdateStatus] = useState("idle");
  const [newApiStatus, setNewApiStatus] = useState("idle");
  const [isReversing, setIsReversing] = useState(false);
  const [originalPayload, setOriginalPayload] = useState(null);
  const [isAuthEnabled, setIsAuthEnabled] = useState(false);
  const [latency, setLatency] = useState(0);
  const [rateLimit, setRateLimit] = useState(0);
  const [statusCode, setStatusCode] = useState(200);
  const [authScheme, setAuthScheme] = useState("BearerAuth");
  const [headers, setHeaders] = useState([]);
  const [cookies, setCookies] = useState([]);
  const [responseHeaders, setResponseHeaders] = useState([]);
  const [expectedToken, setExpectedToken] = useState('');
  const [expectedApiKey, setExpectedApiKey] = useState('');
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [currentJobId, setCurrentJobId] = useState(null);
  const [copiedCurl, setCopiedCurl] = useState(false);

  // Refs for timers & cleanup
  const timeoutsRef = useRef([]);
  const copyTimeoutRef = useRef(null);
  const pollFallbackTimerRef = useRef(null);
  const pollRetryTimerRef = useRef(null);
  const activeJobIdRef = useRef(null);
  const isAiLoadingRef = useRef(false);
  const mountedRef = useRef(true);

  const safeTimeout = (callback, delay) => {
    const id = setTimeout(() => {
      callback();
      timeoutsRef.current = timeoutsRef.current.filter((t) => t !== id);
    }, delay);
    timeoutsRef.current.push(id);
    return id;
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
      timeoutsRef.current.forEach(clearTimeout);
      if (timerRef.current) clearInterval(timerRef.current);
      if (pollFallbackTimerRef.current) clearTimeout(pollFallbackTimerRef.current);
      if (pollRetryTimerRef.current) clearTimeout(pollRetryTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!user?.username) return;
    const roomName = `user:${user.username}`;
    acquireRoom(roomName);
    return () => releaseRoom(roomName);
  }, [user?.username]);

  const safeParseJSON = (str) => {
    if (!str || !str.trim()) return null;
    try {
      return JSON.parse(str);
    } catch {
      return null;
    }
  };

  const isKeyDuplicate = (items, key, excludeIndex = -1) => {
    const normalizedKey = key.trim().toLowerCase();
    if (!normalizedKey) return false;
    return items.some((item, idx) =>
      idx !== excludeIndex && item.key && item.key.trim().toLowerCase() === normalizedKey
    );
  };

  useEffect(() => {
    if (!currentVersionData) return;
    setProtocol(currentVersionData.protocol || 'http');
    setMethod(currentVersionData.method || 'GET');
    setUrlPath(currentVersionData.urlPath || '');
    setIncludeAIResponse(currentVersionData.airesponse === true || currentVersionData.includeAiresponse === true);
    setStatusCode(currentVersionData.statusCode || 200);

    if (currentVersionData.pathParams && Array.isArray(currentVersionData.pathParams)) {
      setPathParams(currentVersionData.pathParams);
    } else if (currentVersionData.pathParameters) {
      setPathParams(Object.entries(currentVersionData.pathParameters).map(([k, v]) => ({ key: k, value: v || '' })));
    } else {
      setPathParams([]);
    }

    if (currentVersionData.queryParams && Array.isArray(currentVersionData.queryParams)) {
      setQueryParams(currentVersionData.queryParams);
    } else if (currentVersionData.queryParameters) {
      setQueryParams(Object.entries(currentVersionData.queryParameters).map(([k, v]) => ({ key: k, value: v || '' })));
    } else {
      setQueryParams([]);
    }

    setRequestBody(currentVersionData.requestBody ? JSON.stringify(currentVersionData.requestBody, null, 2) : '');
    setResponseBody(currentVersionData.responseBody ? JSON.stringify(currentVersionData.responseBody, null, 2) : '');
    setIsAuthEnabled(currentVersionData.isAuthEnabled === true);
    setAuthScheme(currentVersionData.authScheme || 'BearerAuth');
    setLatency(currentVersionData.latency || 0);
    setRateLimit(currentVersionData.rateLimit || 0);
    setHeaders(Array.isArray(currentVersionData.headers) ? currentVersionData.headers : []);
    setResponseHeaders(Array.isArray(currentVersionData.responseHeaders) ? currentVersionData.responseHeaders : []);
    setCookies(Array.isArray(currentVersionData.cookies) ? currentVersionData.cookies : []);
    setExpectedToken(currentVersionData.expectedToken || '');
    setExpectedApiKey(currentVersionData.expectedApiKey || '');
  }, [currentVersionData]);

  const extractPathParams = useCallback((path) => {
    const regex = /:([a-zA-Z_][a-zA-Z0-9_]*)/g;
    const matches = [...path.matchAll(regex)];
    const keys = matches.map((m) => m[1]);
    setPathParams((prev) => keys.map((key) => prev.find((p) => p.key === key) || { key, value: '' }));
  }, []);

  const handleUrlPathChange = (e) => {
    const path = e.target.value;
    setUrlPath(path);
    extractPathParams(path);
  };

  const updatePathParam = (key, value) => {
    setPathParams((prev) => prev.map((p) => (p.key === key ? { ...p, value } : p)));
  };

  const addPathParam = useCallback(() => {
    const trimmedKey = newPathKey.trim();
    if (!trimmedKey) {
      showWarning('Please enter a path parameter key.');
      return false;
    }
    if (isKeyDuplicate(pathParams, trimmedKey)) {
      showWarning(`Path parameter "${trimmedKey}" already exists.`);
      return false;
    }
    let newPath = urlPath;
    const trimmedValue = newPathValue.trim();
    if (!newPath.includes(`:${trimmedKey}`)) {
      newPath = newPath + (newPath.endsWith('/') ? '' : '/') + `:${trimmedKey}`;
      setUrlPath(newPath);
    }
    setPathParams((prev) => {
      const regex = /:([a-zA-Z_][a-zA-Z0-9_]*)/g;
      const matches = [...newPath.matchAll(regex)];
      const keys = matches.map((m) => m[1]);
      const newParams = keys.map((key) => prev.find((p) => p.key === key) || { key, value: trimmedValue });
      return newParams.map((p) => (p.key === trimmedKey ? { ...p, value: trimmedValue } : p));
    });
    setNewPathKey('');
    setNewPathValue('');
    setShowPathParamInput(false);
    return true;
  }, [newPathKey, newPathValue, urlPath, pathParams, showWarning]);

  const removePathParam = (key) => {
    const newUrlPath = urlPath.replace(new RegExp(`\/?:${key}(?=\/|$)`), '').replace(/\/+/g, '/');
    setUrlPath(newUrlPath);
    extractPathParams(newUrlPath);
  };

  const updateQueryParam = useCallback((key, value) => {
    setQueryParams((prev) => {
      const existing = prev.find((q) => q.key === key);
      if (existing) return prev.map((q) => (q.key === key ? { ...q, value } : q));
      return [...prev, { key, value }];
    });
  }, []);

  const removeQueryParam = useCallback((key) => {
    setQueryParams((prev) => prev.filter((q) => q.key !== key));
  }, []);

  const addQueryParam = useCallback(() => {
    const trimmedKey = newQueryKey.trim();
    const trimmedValue = newQueryValue.trim();
    if (!trimmedKey || !trimmedValue) {
      showWarning('Please enter both a key and a value for the query parameter.');
      return false;
    }
    if (isKeyDuplicate(queryParams, trimmedKey)) {
      showWarning(`Query parameter "${trimmedKey}" already exists.`);
      return false;
    }
    setQueryParams((prev) => [...prev, { key: trimmedKey, value: trimmedValue }]);
    setNewQueryKey('');
    setNewQueryValue('');
    setShowQueryParamInput(false);
    return true;
  }, [newQueryKey, newQueryValue, queryParams, showWarning]);

  const handleAddRow = (setter) => setter((prev) => [...prev, { key: "", value: "" }]);
  const handleRemoveRow = (setter, idx) => setter((prev) => prev.filter((_, i) => i !== idx));
  const handleUpdateRow = (setter, idx, field, val) =>
    setter((prev) => prev.map((item, i) => (i === idx ? { ...item, [field]: val } : item)));

  const handleAddCookie = () => {
    setCookies((prev) => [
      ...prev,
      {
        key: "",
        value: "",
        options: { httpOnly: false, secure: false, sameSite: "Lax", maxAge: "", domain: "", path: "/" },
      },
    ]);
  };

  const handleUpdateCookieOption = (idx, option, val) => {
    setCookies((prev) =>
      prev.map((item, i) =>
        i === idx ? { ...item, options: { ...item.options, [option]: val } } : item
      )
    );
  };

  const buildFinalUrl = () => {
    const baseUrlWithoutProtocol = MOCK_API_BASE_URL.replace(/^https?:\/\//, '');
    let finalUrl = `${protocol}://${baseUrlWithoutProtocol}`;

    let path = urlPath || '';
    path = path.replace(/[^a-zA-Z0-9/:_-]/g, '').replace(/\/+/g, '/');
    if (path.startsWith('/')) path = path.substring(1);
    if (path.endsWith('/')) path = path.slice(0, -1);

    pathParams.forEach((param) => {
      const placeholder = `:${param.key}`;
      let value = param.value || `{${param.key}}`;
      value = value.replace(/[^a-zA-Z0-9_-]/g, '');
      path = path.replace(new RegExp(placeholder, 'g'), value);
    });

    if (path) finalUrl += '/' + path;

    const activeParams = queryParams.filter((q) => q.key && q.value);
    if (activeParams.length > 0) {
      const queryStrings = [];
      for (const q of activeParams) {
        let key = q.key.replace(/[^a-zA-Z0-9_]/g, '');
        let value = q.value.replace(/[^a-zA-Z0-9_\-.]/g, '');
        if (key && value) queryStrings.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
      }
      if (queryStrings.length > 0) finalUrl += '?' + queryStrings.join('&');
    }
    return finalUrl;
  };

  const finalUrl = useMemo(() => buildFinalUrl(), [protocol, urlPath, pathParams, queryParams]);

  // Only show loaded version's saved actualFullUrl if the user/AI hasn't modified URL/protocol/method
  const activeVersionUrl = useMemo(() => {
    if (!currentVersionData?.actualFullUrl) return '';
    const normLoadedPath = (currentVersionData.urlPath || '').replace(/^\/+|\/+$/g, '');
    const normCurrentPath = (urlPath || '').replace(/^\/+|\/+$/g, '');
    const sameProto = (currentVersionData.protocol || 'http') === protocol;
    const sameMethod = (currentVersionData.method || 'GET').toUpperCase() === method.toUpperCase();
    if (normLoadedPath === normCurrentPath && sameProto && sameMethod) {
      return currentVersionData.actualFullUrl;
    }
    return '';
  }, [currentVersionData, urlPath, protocol, method]);

  const copyToClipboard = async () => {
    const urlToCopy = activeVersionUrl || finalUrl;
    if (!urlToCopy) return;
    await navigator.clipboard.writeText(urlToCopy);
    setCopied(true);
    if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
    copyTimeoutRef.current = setTimeout(() => setCopied(false), 2000);
  };

  const resetStatus = (setter) => setter("idle");

  const updateAPI = async () => {
    if (updateStatus === "loading" || updateStatus === "success") return;
    setUpdateStatus("loading");
    const project_id = currentProject?.id;
    const urlpath = urlPath;
    if (!project_id || !urlpath) {
      setUpdateStatus("error");
      showWarning('Please select a workspace and enter a URL path.');
      safeTimeout(() => resetStatus(setUpdateStatus), 2000);
      return;
    }
    let parsedRequestBody = null;
    let parsedResponseBody = null;
    try {
      if (requestBody.trim()) parsedRequestBody = JSON.parse(requestBody);
      if (responseBody.trim()) parsedResponseBody = JSON.parse(responseBody);
    } catch {
      setUpdateStatus("error");
      showError('Invalid JSON in Request or Response Body.');
      safeTimeout(() => resetStatus(setUpdateStatus), 2000);
      return;
    }
    const apihistorydata = {
      protocol, method, pathParams, queryParams, headers, responseHeaders, cookies,
      isAuthEnabled, authScheme, latency, rateLimit, statusCode,
      requestBody: parsedRequestBody, responseBody: parsedResponseBody,
      expectedToken, expectedApiKey,
    };
    try {
      const data = await apiClient.post(UPDATE_API_URL, {
        project_id,
        urlpath,
        apihistorydata,
        airesponse: includeAIResponse,
      });

      if (data.version && user?.username) {
        await loadVersion(project_id, user.username, urlpath, data.version, { skipCache: true });
      }
      setUpdateStatus("success");
      showSuccess(`Endpoint '${urlpath}' updated to ${data.version || 'new version'}!`);
      window.dispatchEvent(new CustomEvent('mockapi:history_updated', { detail: { projectId: project_id, urlpath } }));
      safeTimeout(() => resetStatus(setUpdateStatus), 2000);
    } catch (err) {
      setUpdateStatus("error");
      showError(err.message || 'Failed to update API endpoint');
      safeTimeout(() => resetStatus(setUpdateStatus), 2000);
    }
  };

  const handleNewAPI = async () => {
    if (newApiStatus === "loading" || newApiStatus === "success" || newApiStatus === "exists") return;
    setNewApiStatus("loading");
    const project_id = currentProject?.id;
    const urlpath = urlPath;
    if (!project_id || !urlpath) {
      setNewApiStatus("error");
      showWarning('Please select a workspace and enter a URL path.');
      safeTimeout(() => resetStatus(setNewApiStatus), 2000);
      return;
    }
    let parsedRequestBody = null;
    let parsedResponseBody = null;
    try {
      if (requestBody.trim()) parsedRequestBody = JSON.parse(requestBody);
      if (responseBody.trim()) parsedResponseBody = JSON.parse(responseBody);
    } catch {
      setNewApiStatus("error");
      showError('Invalid JSON in Request or Response body.');
      safeTimeout(() => resetStatus(setNewApiStatus), 2000);
      return;
    }
    const apihistorydata = {
      protocol, method, pathParams, queryParams, headers, responseHeaders, cookies,
      isAuthEnabled, authScheme, latency, rateLimit, statusCode,
      requestBody: parsedRequestBody, responseBody: parsedResponseBody,
      expectedToken, expectedApiKey,
    };
    try {
      const data = await apiClient.post(ADD_API_URL, {
        project_id,
        urlpath,
        apihistorydata,
        airesponse: includeAIResponse,
      });

      if (user?.username) {
        await loadVersion(project_id, user.username, urlpath, 'v1', { skipCache: true });
      }
      setNewApiStatus("success");
      showSuccess(`API endpoint '${urlpath}' created successfully!`);
      window.dispatchEvent(new CustomEvent('mockapi:history_updated', { detail: { projectId: project_id, urlpath } }));
      safeTimeout(() => resetStatus(setNewApiStatus), 2000);
    } catch (err) {
      if (err.status === 409 || (err.message && err.message.toLowerCase().includes("already"))) {
        setNewApiStatus("exists");
        showWarning('URL path already exists. Click Update to create a new version.');
      } else {
        setNewApiStatus("error");
        showError(err.message || 'Failed to create API endpoint');
      }
      safeTimeout(() => resetStatus(setNewApiStatus), 2000);
    }
  };

  // Normalize AI / URL result and propagate across all studio UI components
  const normalizeAndApplyBlueprint = useCallback((result, { startReverseTimer = false } = {}) => {
    if (!result || typeof result !== 'object') return;

    // Detach any previously selected version's actualFullUrl so new URL propagates everywhere
    clearVersion();

    let rawPath = typeof result.urlPath === 'string' ? result.urlPath.trim() : '';
    let detectedProtocol = result.protocol ? String(result.protocol).toLowerCase() : null;
    const queryMap = new Map(
      (Array.isArray(result.queryParams) ? result.queryParams : [])
        .filter((q) => q && q.key)
        .map((q) => [String(q.key).trim(), String(q.value ?? '')])
    );

    if (/^https?:\/\//i.test(rawPath)) {
      try {
        const parsed = new URL(rawPath);
        if (!result.protocol) detectedProtocol = parsed.protocol.replace(':', '').toLowerCase();
        rawPath = `${parsed.pathname}${parsed.search}`;
      } catch (_) {
        rawPath = rawPath.replace(/^https?:\/\/[^/]+/i, '');
      }
    }

    const [pathPart, queryPart] = rawPath.split('?');
    if (queryPart) {
      const sp = new URLSearchParams(queryPart);
      for (const [k, v] of sp.entries()) {
        const cleanK = k.trim();
        if (cleanK && !queryMap.has(cleanK)) {
          queryMap.set(cleanK, v || 'value');
        }
      }
    }

    const cleanUrlPath = (pathPart || '')
      .replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, ':$1')
      .replace(/^\/+|\/+$/g, '')
      .replace(/\/+/g, '/');

    const incomingPathParamMap = new Map(
      (Array.isArray(result.pathParams) ? result.pathParams : [])
        .filter((p) => p && p.key)
        .map((p) => [String(p.key).trim(), String(p.value ?? '')])
    );
    const syncedPathParams = [];
    const seenPathKeys = new Set();
    for (const m of cleanUrlPath.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
      const key = m[1];
      if (!seenPathKeys.has(key)) {
        seenPathKeys.add(key);
        syncedPathParams.push({ key, value: incomingPathParamMap.get(key) ?? '' });
      }
    }
    // Preserve any extra explicit pathParams that weren't in urlPath
    for (const [key, value] of incomingPathParamMap.entries()) {
      if (!seenPathKeys.has(key)) {
        syncedPathParams.push({ key, value });
      }
    }

    const syncedQueryParams = Array.from(queryMap.entries()).map(([key, value]) => ({ key, value }));

    setProtocol(detectedProtocol === 'https' ? 'https' : 'http');
    setMethod(result.method ? String(result.method).toUpperCase() : 'GET');
    setUrlPath(cleanUrlPath);
    setPathParams(syncedPathParams);
    setQueryParams(syncedQueryParams);
    setRequestBody(
      result.requestBody
        ? (typeof result.requestBody === 'string' ? result.requestBody : JSON.stringify(result.requestBody, null, 2))
        : ''
    );
    setResponseBody(
      result.responseBody
        ? (typeof result.responseBody === 'string' ? result.responseBody : JSON.stringify(result.responseBody, null, 2))
        : ''
    );
    setIsAuthEnabled(Boolean(result.isAuthEnabled));
    setAuthScheme(result.authScheme || 'BearerAuth');
    setExpectedToken(result.expectedToken || '');
    setExpectedApiKey(result.expectedApiKey || '');
    setLatency(Number(result.latency) || 0);
    setRateLimit(Number(result.rateLimit) || 0);
    setStatusCode(Number(result.statusCode) || 200);
    setHeaders(Array.isArray(result.headers) ? result.headers : []);
    setResponseHeaders(Array.isArray(result.responseHeaders) ? result.responseHeaders : []);
    setCookies(Array.isArray(result.cookies) ? result.cookies : []);
    setIncludeAIResponse(Boolean(result.includeAIResponse));

    if (startReverseTimer) {
      if (timerRef.current) clearInterval(timerRef.current);
      setReverseTimer(OTP_TIMER);
      timerRef.current = setInterval(() => {
        setReverseTimer((prev) => {
          if (prev <= 1) {
            clearInterval(timerRef.current);
            setOriginalPayload(null);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
  }, [clearVersion]);

  const applyAiResult = useCallback((result) => {
    normalizeAndApplyBlueprint(result, { startReverseTimer: true });
  }, [normalizeAndApplyBlueprint]);

  const clearPendingAiJob = useCallback(() => {
    if (pollFallbackTimerRef.current) clearTimeout(pollFallbackTimerRef.current);
    if (pollRetryTimerRef.current) clearTimeout(pollRetryTimerRef.current);
    activeJobIdRef.current = null;
    isAiLoadingRef.current = false;
    setIsAiLoading(false);
    setCurrentJobId(null);
    localStorage.removeItem('pending_ai_job');
  }, []);

  const pollForResult = useCallback(async (jobId, attempt = 0) => {
    if (!mountedRef.current || activeJobIdRef.current !== jobId) return;
    if (attempt >= 45) {
      clearPendingAiJob();
      showError('AI request timed out. Please try again.');
      return;
    }
    try {
      const data = await apiClient.get(`/api/ai-result/${jobId}`, { skipCache: true });
      if (!mountedRef.current || activeJobIdRef.current !== jobId) return;
      if (data.status === 'completed') {
        applyAiResult(data.result);
        clearPendingAiJob();
      } else if (data.status === 'pending') {
        pollRetryTimerRef.current = setTimeout(() => pollForResult(jobId, attempt + 1), 1500);
      } else if (data.status === 'failed') {
        clearPendingAiJob();
        showError(data.error || 'AI generation failed');
      }
    } catch {
      if (!mountedRef.current || activeJobIdRef.current !== jobId) return;
      pollRetryTimerRef.current = setTimeout(() => pollForResult(jobId, attempt + 1), 3000);
    }
  }, [applyAiResult, clearPendingAiJob, showError]);

  const startPollFallback = useCallback((jobId) => {
    if (pollFallbackTimerRef.current) clearTimeout(pollFallbackTimerRef.current);
    pollFallbackTimerRef.current = setTimeout(() => {
      if (mountedRef.current && isAiLoadingRef.current && activeJobIdRef.current === jobId) {
        pollForResult(jobId, 0);
      }
    }, 2500);
  }, [pollForResult]);

  useEffect(() => {
    if (!socket) return;
    const onResponse = (data) => {
      if (data?.jobId && data.jobId === activeJobIdRef.current) {
        applyAiResult(data.response);
        clearPendingAiJob();
      }
    };
    const onError = (data) => {
      if (data?.jobId && data.jobId === activeJobIdRef.current) {
        clearPendingAiJob();
        showError(data.error || 'AI request failed');
      }
    };
    socket.on('ai:response', onResponse);
    socket.on('ai:error', onError);
    return () => {
      socket.off('ai:response', onResponse);
      socket.off('ai:error', onError);
    };
  }, [applyAiResult, clearPendingAiJob, showError]);

  useEffect(() => {
    const pending = localStorage.getItem('pending_ai_job');
    if (pending) {
      try {
        const { jobId, timestamp } = JSON.parse(pending);
        if (!jobId || (timestamp && Date.now() - timestamp > 120000)) {
          localStorage.removeItem('pending_ai_job');
          return;
        }
        activeJobIdRef.current = jobId;
        isAiLoadingRef.current = true;
        setIsAiLoading(true);
        setCurrentJobId(jobId);
        pollForResult(jobId, 0);
      } catch {
        localStorage.removeItem('pending_ai_job');
      }
    }
  }, [pollForResult]);

  const handleAskAi = async () => {
    if (isAiLoadingRef.current) return;
    const parsedRequestBody = safeParseJSON(requestBody);
    const parsedResponseBody = safeParseJSON(responseBody);
    const payload = {
      protocol, method, urlPath, pathParams, queryParams,
      requestBody: parsedRequestBody, responseBody: parsedResponseBody,
      isAuthEnabled, authScheme, latency, rateLimit, headers, responseHeaders, cookies,
      expectedToken, expectedApiKey, includeAIResponse, statusCode, geminiInput,
    };
    setGeminiInput('');
    setOriginalPayload(payload);
    isAiLoadingRef.current = true;
    setIsAiLoading(true);
    try {
      const data = await apiClient.post(ASK_AI_URL, payload);
      if (data.protocol) {
        applyAiResult(data);
        isAiLoadingRef.current = false;
        setIsAiLoading(false);
        return;
      }
      if (data.jobId) {
        const jobId = data.jobId;
        activeJobIdRef.current = jobId;
        setCurrentJobId(jobId);
        localStorage.setItem('pending_ai_job', JSON.stringify({ jobId, timestamp: Date.now() }));
        startPollFallback(jobId);
      } else {
        throw new Error('Unexpected server response');
      }
    } catch (error) {
      console.error('AI request failed:', error);
      clearPendingAiJob();
      showError(error.message || 'AI request failed');
    }
  };

  const handleReverseAi = async () => {
    if (timerRef.current) clearInterval(timerRef.current);
    setReverseTimer(0);
    if (!originalPayload) {
      showWarning('No previous AI suggestion to revert');
      return;
    }
    setIsReversing(true);
    try {
      const result = await apiClient.post(REVERSE_AI_URL, originalPayload);
      if (result.previousData) {
        normalizeAndApplyBlueprint(result.previousData, { startReverseTimer: false });
        setOriginalPayload(null);
        showInfo('Reverted AI suggestion to previous blueprint');
      } else {
        showWarning('Could not retrieve previous data (maybe expired)');
      }
    } catch (error) {
      console.error('Reverse AI error:', error);
      showError('Failed to revert AI suggestion');
    } finally {
      setIsReversing(false);
    }
  };

  const handleStatusCodeChange = (e) => {
    const rawValue = e.target.value;
    if (rawValue === '') { setStatusCode(''); return; }
    const num = Number(rawValue);
    if (!isNaN(num)) setStatusCode(num);
  };

  const handleStatusCodeBlur = () => {
    let num = statusCode === '' ? 200 : Number(statusCode);
    if (isNaN(num)) num = 200;
    num = Math.min(599, Math.max(100, num));
    setStatusCode(num);
  };

  const generateCurlCommand = useCallback(() => {
    const targetUrl = activeVersionUrl || finalUrl;
    if (!targetUrl) return '';
    let curl = `curl -X ${method} "${targetUrl}"`;
    const allHeaders = [...headers];
    if (isAuthEnabled) {
      if (authScheme === 'BearerAuth' && expectedToken) {
        allHeaders.push({ key: 'Authorization', value: `Bearer ${expectedToken}` });
      } else if (authScheme === 'ApiKeyAuth' && expectedApiKey) {
        allHeaders.push({ key: 'X-API-Key', value: expectedApiKey });
      }
    }
    if (requestBody && requestBody.trim()) {
      const hasContentType = allHeaders.some((h) => h.key.toLowerCase() === 'content-type');
      if (!hasContentType) allHeaders.push({ key: 'Content-Type', value: 'application/json' });
    }
    allHeaders.forEach(({ key, value }) => {
      if (key && value) curl += ` -H "${key}: ${value.replace(/"/g, '\\"')}"`;
    });
    const cookiePairs = cookies.filter((c) => c.key && c.value).map((c) => `${c.key}=${c.value}`);
    if (cookiePairs.length > 0) curl += ` -H "Cookie: ${cookiePairs.join('; ')}"`;
    if (requestBody && requestBody.trim()) {
      const escapedBody = requestBody.replace(/'/g, "'\\''");
      curl += ` -d '${escapedBody}'`;
    }
    return curl;
  }, [method, activeVersionUrl, finalUrl, headers, cookies, isAuthEnabled, authScheme, expectedToken, expectedApiKey, requestBody]);

  const handleCopyCurl = useCallback(() => {
    const curl = generateCurlCommand();
    if (!curl) return;
    const fallbackCopy = (text) => {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try { document.execCommand('copy'); setCopiedCurl(true); } catch { alert('Failed to copy cURL command.'); }
      document.body.removeChild(textarea);
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
      copyTimeoutRef.current = setTimeout(() => setCopiedCurl(false), 2000);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(curl).then(() => {
        setCopiedCurl(true);
        if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
        copyTimeoutRef.current = setTimeout(() => setCopiedCurl(false), 2000);
      }).catch(() => fallbackCopy(curl));
    } else {
      fallbackCopy(curl);
    }
  }, [generateCurlCommand]);

  // ─── THEME‑AWARE STYLES ─────────────────────────────────────
  const cardBg = w ? "bg-white" : "bg-zinc-900";
  const borderColor = w ? "border-gray-200" : "border-zinc-800";
  const cardBorder = `border ${borderColor}`;
  const sectionLabel = w ? "text-gray-600 font-semibold" : "text-zinc-300 font-semibold";
  const mutedText = w ? "text-gray-400" : "text-zinc-500";
  const inputClass = w
    ? "bg-white border border-gray-300 text-gray-800 placeholder-gray-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 transition-all"
    : "bg-zinc-900 border border-zinc-700 text-zinc-300 placeholder-zinc-500 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 transition-all";
  const btnPrimary = "bg-blue-600 hover:bg-blue-500 text-white px-3 py-1 rounded text-xs font-medium transition-colors disabled:opacity-60 disabled:cursor-not-allowed";
  const miniBtn = w
    ? "bg-gray-100 hover:bg-gray-200 text-gray-500 border border-gray-200 px-2 py-0.5 rounded text-xs font-medium transition-colors"
    : "bg-zinc-800 hover:bg-zinc-700 text-zinc-400 border border-zinc-700 px-2 py-0.5 rounded text-xs font-medium transition-colors";

  const renderButtonContent = (status, text) => {
    if (status === "loading") {
      return (
        <div className="flex items-center justify-center w-full h-full min-w-12.5">
          <svg className="animate-spin h-3.5 w-3.5 text-blue-500" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
          </svg>
        </div>
      );
    }
    if (status === "success") return <div className="flex items-center justify-center w-full h-full text-green-500 font-bold scale-110">✓</div>;
    if (status === "exists") return <span className="text-amber-500 whitespace-nowrap">Already Present</span>;
    if (status === "error") return <span className="text-red-500">Error</span>;
    return text;
  };

  return (
    <main className={`w-full h-full overflow-hidden flex flex-col min-w-0 ${w ? "bg-gray-50" : "bg-zinc-950"}`}>
      {/* Header */}
      <div className={`px-6 py-3 text-sm font-medium shrink-0 border-b select-none flex items-center ${
        w ? "text-gray-700 bg-white border-gray-200" : "text-zinc-300 bg-zinc-950 border-zinc-800"
      }`}>
        <span className="flex items-center gap-2">
          <span className="text-blue-500">⚡</span> API Builder
        </span>
        <span className={`ml-auto text-xs ${mutedText}`}>
          {currentProject?.name || "No workspace selected"}
        </span>
      </div>

      {/* Scrollable content */}
      <div className={`flex-1 h-full overflow-y-auto px-6 py-6 space-y-6 custom-scrollbar transition-colors duration-150 ${
        w ? "bg-gray-50 text-gray-800" : "bg-zinc-950 text-zinc-300"
      }`}>
        {/* UrlBuilder section */}
        <div className={`rounded-xl ${cardBg} ${cardBorder} p-4 shadow-sm`}>
          <UrlBuilder
            protocol={protocol} setProtocol={setProtocol}
            method={method} setMethod={setMethod}
            urlPath={urlPath} setUrlPath={handleUrlPathChange}
            finalUrl={finalUrl} actualFullUrl={activeVersionUrl}
            copied={copied} copyToClipboard={copyToClipboard}
            onOpenCodeExport={() => setIsCodeExportOpen(true)}
            mutedTxt={mutedText} inp={inputClass} miniBtn={miniBtn} w={w}
          />
        </div>

        {/* Auth, latency, rate limit, status code */}
        <div className={`rounded-xl ${cardBg} ${cardBorder} p-4 shadow-sm`}>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <Authtokenetc
              isAuthEnabled={isAuthEnabled} setIsAuthEnabled={setIsAuthEnabled}
              latency={latency} setLatency={setLatency}
              rateLimit={rateLimit} setRateLimit={setRateLimit}
              authScheme={authScheme} setAuthScheme={setAuthScheme}
              w={w} mutedTxt={mutedText} inp={inputClass}
            />
            {isAuthEnabled && authScheme === 'BearerAuth' && (
              <div className="flex items-center gap-2">
                <span className={`text-xs ${sectionLabel}`}>Bearer token:</span>
                <input type="text" value={expectedToken} onChange={(e) => setExpectedToken(e.target.value)}
                  placeholder="Leave empty to accept any" className={`px-2 py-1 text-xs rounded ${inputClass}`} />
              </div>
            )}
            {isAuthEnabled && authScheme === 'ApiKeyAuth' && (
              <div className="flex items-center gap-2">
                <span className={`text-xs ${sectionLabel}`}>API Key:</span>
                <input type="text" value={expectedApiKey} onChange={(e) => setExpectedApiKey(e.target.value)}
                  placeholder="Leave empty to accept any" className={`px-2 py-1 text-xs rounded ${inputClass}`} />
              </div>
            )}
            <div className="flex items-center gap-2 ml-auto">
              <span className={`text-xs ${sectionLabel}`}>Status Code:</span>
              <input type="number" value={statusCode === '' ? '' : statusCode}
                onChange={handleStatusCodeChange} onBlur={handleStatusCodeBlur}
                min="100" max="599" className={`w-16 px-2 py-1 text-xs rounded text-right ${inputClass}`} />
            </div>
          </div>
        </div>

        {/* Path & Query params */}
        <div className={`rounded-xl ${cardBg} ${cardBorder} shadow-sm overflow-hidden`}>
          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-gray-200 dark:divide-zinc-800">
            <div className="p-4">
              <PathParamsSection
                pathParams={pathParams} updatePathParam={updatePathParam} setPathParams={setPathParams}
                showPathParamInput={showPathParamInput} setShowPathParamInput={setShowPathParamInput}
                newPathKey={newPathKey} setNewPathKey={setNewPathKey}
                newPathValue={newPathValue} setNewPathValue={setNewPathValue}
                addPathParam={addPathParam} removePathParam={removePathParam}
                labelTxt={sectionLabel} miniBtn={miniBtn} inp={inputClass} mutedTxt={mutedText} w={w}
              />
            </div>
            <div className="p-4">
              <QueryParamsSection
                queryParams={queryParams} updateQueryParam={updateQueryParam} removeQueryParam={removeQueryParam}
                showQueryParamInput={showQueryParamInput} setShowQueryParamInput={setShowQueryParamInput}
                newQueryKey={newQueryKey} setNewQueryKey={setNewQueryKey}
                newQueryValue={newQueryValue} setNewQueryValue={setNewQueryValue}
                addQueryParam={addQueryParam}
                labelTxt={sectionLabel} miniBtn={miniBtn} inp={inputClass} mutedTxt={mutedText} w={w}
              />
            </div>
          </div>
        </div>

        {/* Headers & Response headers */}
        <div className={`rounded-xl ${cardBg} ${cardBorder} shadow-sm overflow-hidden`}>
          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-gray-200 dark:divide-zinc-800">
            <div className="p-4">
              <div className="flex items-center justify-between mb-3">
                <span className={`text-xs ${sectionLabel}`}>Request Headers ({headers.length})</span>
                <button type="button" onClick={() => handleAddRow(setHeaders)} className={btnPrimary}>+ Add</button>
              </div>
              <div className="space-y-2 max-h-48 overflow-y-auto pr-1 custom-scrollbar">
                {headers.map((item, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input type="text" value={item.key} placeholder="X-Request-Id"
                      onChange={(e) => {
                        const newKey = e.target.value;
                        if (isKeyDuplicate(headers, newKey, idx)) {
                          showWarning(`Request header "${newKey}" already exists.`); return;
                        }
                        handleUpdateRow(setHeaders, idx, "key", newKey);
                      }}
                      className={`w-1/3 px-2 py-1 text-xs rounded font-mono outline-none ${inputClass}`} />
                    <input type="text" value={item.value} placeholder="Value"
                      onChange={(e) => handleUpdateRow(setHeaders, idx, "value", e.target.value)}
                      className={`flex-1 px-2 py-1 text-xs rounded font-mono outline-none ${inputClass}`} />
                    <button type="button" onClick={() => handleRemoveRow(setHeaders, idx)} className="text-zinc-500 hover:text-rose-400 text-xs px-1">✕</button>
                  </div>
                ))}
                {headers.length === 0 && <span className={`text-xs italic ${mutedText} block pt-1`}>No request headers compiled.</span>}
              </div>
            </div>
            <div className="p-4">
              <div className="flex items-center justify-between mb-3">
                <span className={`text-xs ${sectionLabel}`}>Response Headers ({responseHeaders.length})</span>
                <button type="button" onClick={() => handleAddRow(setResponseHeaders)} className={btnPrimary}>+ Add</button>
              </div>
              <div className="space-y-2 max-h-48 overflow-y-auto pr-1 custom-scrollbar">
                {responseHeaders.map((item, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input type="text" value={item.key} placeholder="Access-Control-Allow-Origin"
                      onChange={(e) => {
                        const newKey = e.target.value;
                        if (isKeyDuplicate(responseHeaders, newKey, idx)) {
                          showWarning(`Response header "${newKey}" already exists.`); return;
                        }
                        handleUpdateRow(setResponseHeaders, idx, "key", newKey);
                      }}
                      className={`w-1/3 px-2 py-1 text-xs rounded font-mono outline-none ${inputClass}`} />
                    <input type="text" value={item.value} placeholder="value or *"
                      onChange={(e) => handleUpdateRow(setResponseHeaders, idx, "value", e.target.value)}
                      className={`flex-1 px-2 py-1 text-xs rounded font-mono outline-none ${inputClass}`} />
                    <button type="button" onClick={() => handleRemoveRow(setResponseHeaders, idx)} className="text-zinc-500 hover:text-rose-400 text-xs px-1">✕</button>
                  </div>
                ))}
                {responseHeaders.length === 0 && <span className={`text-xs italic ${mutedText} block pt-1`}>No custom response headers attached.</span>}
              </div>
            </div>
          </div>
        </div>

        {/* Cookies & cURL */}
        <div className={`rounded-xl ${cardBg} ${cardBorder} shadow-sm overflow-hidden`}>
          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-gray-200 dark:divide-zinc-800">
            <div className="p-4">
              <div className="flex items-center justify-between mb-3">
                <span className={`text-xs ${sectionLabel}`}>Stateful Cookies ({cookies.length})</span>
                <button type="button" onClick={handleAddCookie} className={btnPrimary}>+ Add</button>
              </div>
              <div className="space-y-3 max-h-60 overflow-y-auto pr-1 custom-scrollbar">
                {cookies.map((cookie, idx) => (
                  <div key={idx} className={`flex flex-col gap-1 p-2 rounded border ${w ? "border-gray-200 bg-gray-50" : "border-zinc-700 bg-zinc-900/30"}`}>
                    <div className="flex items-center gap-2">
                      <input type="text" value={cookie.key} placeholder="Name"
                        onChange={(e) => {
                          const newKey = e.target.value;
                          if (isKeyDuplicate(cookies, newKey, idx)) {
                            showWarning(`Cookie "${newKey}" already exists.`); return;
                          }
                          handleUpdateRow(setCookies, idx, "key", newKey);
                        }}
                        className={`flex-1 px-2 py-1 text-xs rounded font-mono outline-none ${inputClass}`} />
                      <input type="text" value={cookie.value} placeholder="Value"
                        onChange={(e) => handleUpdateRow(setCookies, idx, "value", e.target.value)}
                        className={`flex-1 px-2 py-1 text-xs rounded font-mono outline-none ${inputClass}`} />
                      <button type="button" onClick={() => handleRemoveRow(setCookies, idx)} className="text-zinc-500 hover:text-rose-400 text-xs px-1">✕</button>
                    </div>
                    <div className="flex flex-wrap gap-2 items-center text-[10px]">
                      <label className="flex items-center gap-1"><input type="checkbox" checked={cookie.options?.httpOnly || false} onChange={(e) => handleUpdateCookieOption(idx, 'httpOnly', e.target.checked)} /> HttpOnly</label>
                      <label className="flex items-center gap-1"><input type="checkbox" checked={cookie.options?.secure || false} onChange={(e) => handleUpdateCookieOption(idx, 'secure', e.target.checked)} /> Secure</label>
                      <select value={cookie.options?.sameSite || 'Lax'} onChange={(e) => handleUpdateCookieOption(idx, 'sameSite', e.target.value)} className={`text-xs rounded px-1 py-0.5 ${inputClass}`}>
                        <option value="Strict">Strict</option><option value="Lax">Lax</option><option value="None">None</option>
                      </select>
                      <input type="number" placeholder="MaxAge (s)" value={cookie.options?.maxAge || ''} onChange={(e) => handleUpdateCookieOption(idx, 'maxAge', e.target.value === '' ? '' : Number(e.target.value))} className={`w-20 px-1 py-0.5 text-xs rounded ${inputClass}`} />
                      <input type="text" placeholder="Domain" value={cookie.options?.domain || ''} onChange={(e) => handleUpdateCookieOption(idx, 'domain', e.target.value)} className={`w-24 px-1 py-0.5 text-xs rounded ${inputClass}`} />
                      <input type="text" placeholder="Path" value={cookie.options?.path || '/'} onChange={(e) => handleUpdateCookieOption(idx, 'path', e.target.value)} className={`w-16 px-1 py-0.5 text-xs rounded ${inputClass}`} />
                    </div>
                  </div>
                ))}
                {cookies.length === 0 && <span className={`text-xs italic ${mutedText} block pt-1`}>No tracking cookies attached.</span>}
              </div>
            </div>
            <div className="p-4 flex flex-col">
              <div className="flex items-center justify-between mb-3">
                <span className={`text-xs ${sectionLabel}`}>🧪 cURL Command</span>
                <button type="button" onClick={handleCopyCurl} disabled={!finalUrl && !activeVersionUrl}
                  className={btnPrimary}>
                  {copiedCurl ? (<span className="text-green-400 flex items-center gap-1">✓ Copied</span>) : 'Copy'}
                </button>
              </div>
              <pre className={`text-xs font-mono p-3 rounded flex-1 overflow-x-auto whitespace-pre-wrap break-all custom-scrollbar ${
                w ? "bg-gray-50 border border-gray-200 text-gray-800" : "bg-zinc-900/60 border border-zinc-800 text-zinc-400"
              }`}>
                {finalUrl || activeVersionUrl
                  ? generateCurlCommand()
                  : <span className="text-amber-400 italic">💡 Fill in the API details to generate a test curl command.</span>}
              </pre>
            </div>
          </div>
        </div>

        {/* Request / Response panels */}
        <div className={`rounded-xl ${cardBg} ${cardBorder} shadow-sm p-4`}>
          <RequestResponsePanels
            requestBody={requestBody} setRequestBody={setRequestBody}
            responseBody={responseBody} setResponseBody={setResponseBody}
            panel={cardBg} panelHdr={w ? "bg-gray-50 border-b border-gray-200 text-gray-500" : "bg-zinc-900 border-b border-zinc-800 text-zinc-400"} w={w} />
        </div>
      </div>

      {/* Bottom AI section */}
      <div className={`shrink-0 border-t z-20 flex flex-col relative ${
        w ? "border-gray-200 bg-white" : "border-zinc-800 bg-zinc-950"
      }`}>
        <div className={`flex flex-wrap items-center gap-3 px-6 py-3 border-b ${
          w ? "border-gray-200 bg-gray-50/80" : "border-zinc-800 bg-zinc-900/60"
        }`}>
          <span className="text-blue-400 font-medium flex items-center gap-1.5 select-none text-sm">
            <span>✦</span> Ask MockAPI AI
          </span>
          <button
            type="button"
            onClick={handleReverseAi}
            disabled={isReversing || !originalPayload || reverseTimer === 0}
            className="text-blue-400 font-medium flex items-center gap-1.5 hover:underline disabled:opacity-50 text-sm"
          >
            {isReversing ? (
              <div className="flex items-center gap-1">
                <svg className="animate-spin h-3 w-3 text-blue-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
                </svg>
                <span>Reverting...</span>
              </div>
            ) : (
              <><span>↺</span> Reverse AI suggestion</>
            )}
            {reverseTimer > 0 && (
              <span className={`text-xs ml-2 ${w ? "text-gray-400" : "text-zinc-500"}`}>
                ({Math.floor(reverseTimer / 60)}:{String(reverseTimer % 60).padStart(2, '0')})
              </span>
            )}
          </button>
          <div className="flex items-center gap-4 ml-auto">
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <span className={`text-xs ${w ? "text-gray-600" : "text-zinc-400"}`}>Include AI Response</span>
              <div className="relative">
                <input
                  type="checkbox"
                  checked={includeAIResponse}
                  onChange={(e) => setIncludeAIResponse(e.target.checked)}
                  className="sr-only peer"
                />
                <div className={`w-8 h-4 rounded-full transition-colors ${
                  includeAIResponse ? "bg-blue-600" : w ? "bg-gray-300" : "bg-zinc-700"
                }`}></div>
                <div className={`absolute left-0.5 top-0.5 w-3 h-3 rounded-full bg-white transition-transform ${
                  includeAIResponse ? "translate-x-4" : ""
                }`}></div>
              </div>
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsTesterOpen(true)}
                className={`px-3 py-1.5 rounded text-xs font-medium transition-all flex items-center gap-1.5 shadow-sm active:scale-95 ${
                  w
                    ? "bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-300"
                    : "bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-400 border border-emerald-500/30"
                }`}
                title="Send live test request to this mock endpoint"
              >
                <span>🧪</span>
                <span>Test Mock</span>
              </button>
              <button
                type="button"
                onClick={updateAPI}
                disabled={updateStatus === "loading"}
                className={`px-4 py-1.5 rounded text-xs font-medium transition-colors flex items-center justify-center min-w-[80px] ${
                  w ? "bg-white border border-gray-300 text-gray-600 hover:bg-gray-100" : "bg-blue-600 hover:bg-blue-500 text-white"
                }`}
              >
                {renderButtonContent(updateStatus, "Update")}
              </button>
              <button
                type="button"
                onClick={handleNewAPI}
                disabled={newApiStatus === "loading"}
                className={`px-4 py-1.5 rounded text-xs font-medium transition-colors flex items-center justify-center min-w-[80px] ${
                  w ? "bg-white border border-gray-300 text-gray-600 hover:bg-gray-100" : "bg-blue-600 hover:bg-blue-500 text-white"
                }`}
              >
                {renderButtonContent(newApiStatus, "New API")}
              </button>
            </div>
          </div>
        </div>
        <div className="relative w-full h-28 shrink-0 block overflow-visible z-10">
          <textarea
            value={geminiInput}
            onChange={(e) => setGeminiInput(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !isAiLoading) {
                e.preventDefault();
                handleAskAi();
              }
            }}
            className={`w-full h-full px-4 pt-3 pb-12 resize-none outline-none text-sm block relative z-0 ${
              w ? "bg-white text-gray-800 placeholder-gray-400" : "bg-zinc-900 text-zinc-300 placeholder-zinc-500 border-0"
            }`}
            placeholder="Describe endpoint URL, method, params or schema..."
            spellCheck="false"
          />
          <button
            type="button"
            onClick={handleAskAi}
            disabled={isAiLoading}
            className="absolute bottom-3 right-4 z-30 px-4 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded text-xs font-semibold tracking-wide transition-all shadow-md active:scale-95 select-none focus:outline-none disabled:opacity-60"
          >
            {isAiLoading ? (
              <div className="flex items-center gap-1">
                <svg className="animate-spin h-3 w-3 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
                </svg>
                <span>Thinking...</span>
              </div>
            ) : (
              "Ask AI ✦"
            )}
          </button>
        </div>
      </div>

      {/* ─── Modals ─── */}
      <CodeExportModal
        isOpen={isCodeExportOpen}
        onClose={() => setIsCodeExportOpen(false)}
        endpointData={{
          url: activeVersionUrl || finalUrl,
          method,
          headers,
          queryParams,
          requestBody,
          expectedToken,
          expectedApiKey,
          authScheme,
          isAuthEnabled,
        }}
      />

      <MockTesterModal
        isOpen={isTesterOpen}
        onClose={() => setIsTesterOpen(false)}
        endpointData={{
          url: activeVersionUrl || finalUrl,
          method,
          headers,
          queryParams,
          requestBody,
          expectedToken,
          expectedApiKey,
          authScheme,
          isAuthEnabled,
        }}
      />
    </main>
  );
}

export default React.memo(MainContent);