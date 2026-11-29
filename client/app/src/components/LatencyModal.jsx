import React from 'react';

/**
 * Simple modal that displays the measured API latency.
 * Props:
 *   durationMs – latency in milliseconds
 *   onClose   – callback to close the modal
 */
export default function LatencyModal({ durationMs, onClose }) {
  return (
    <div className="fixed inset-0 flex items-center justify-center bg-black/50 z-50">
      <div className="bg-white dark:bg-zinc-800 rounded-lg shadow-lg max-w-sm w-full p-6">
        <h2 className="text-lg font-semibold mb-4 text-gray-800 dark:text-gray-200">API Latency</h2>
        <p className="text-center text-2xl font-mono text-blue-600 dark:text-blue-400">
          {durationMs} ms
        </p>
        <div className="mt-6 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
