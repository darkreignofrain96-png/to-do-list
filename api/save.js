const { prepare, validatePayload, requestGas } = require('./_planner');
module.exports = async (req, res) => {
  if (!prepare(req, res, 'POST')) return;
  try {
    const payload = validatePayload(typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
    const reply = await requestGas({ method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(payload) });
    if (reply.trim() !== 'ok') throw new Error('GASが保存完了を返しませんでした。公開設定・実行ログを確認してください');
    return res.status(200).json({ ok: true });
  } catch (error) { return res.status(502).json({ ok: false, error: error.message }); }
};
