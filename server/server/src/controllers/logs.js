require('../opentelemetry/universal-logger');  // <-- Add this line FIRST

const SystemEventLog = require('../models/SystemEventLog');
const { connectRedis } = require('../config/redis');

async function logs(req, res) {
  try {
    const { projectId, method, url, action, version, username, accessByUsername, statusCode } = req.body;

    if (!projectId || !action || !username) {
      return res.status(400).json({ error: 'Missing required fields: projectId, action, username' });
    }

    const newLog = await SystemEventLog.create({
      projectId,
      method: method || 'GET',
      url: url || '/',
      action,
      version: version || 'v1',
      username,
      accessByUsername: accessByUsername || [],
      statusCode: statusCode || 200,
    });

    const logPayload = newLog.toObject ? newLog.toObject() : { ...newLog };
    logPayload.path = logPayload.url;
    logPayload.status = logPayload.statusCode;

    let published = false;
    try {
      const client = await connectRedis();
      if (client && client.isOpen) {
        await client.del(`initial_logs:${projectId}`).catch(() => {});
        await client.publish('ws:new_api_log', JSON.stringify(logPayload));
        published = true;
      }
    } catch (_) {}

    if (!published && req.io && projectId) {
      req.io.to(projectId).emit('new_api_log', logPayload);
    }

    return res.status(201).json({ success: true, message: 'System event logged successfully' });
  } catch (error) {
    console.error('[logs] Error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
}

module.exports = logs;
