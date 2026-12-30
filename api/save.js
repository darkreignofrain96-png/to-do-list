const { prepare, validatePayload, requestGas } = require('./_planner');
module.exports = async (req, res) => {
  if (!await prepare(req, res, 'POST')) return;
  try {
    const payload = validatePayload(typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
    const reply = await requestGas({ method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(payload) });
    const result = JSON.parse(reply);
    if (result.protocol !== 2) throw new Error('安全な同期に対応した手帳GASへ更新してください');
    if (result.conflict) return res.status(409).json({ ok: false, conflict: true });
    if (!result.ok || !/^[a-f0-9]{64}$/.test(result.revision)) throw new Error(result.error || '保存完了を確認できませんでした');
    return res.status(200).json({ ok: true, revision: result.revision });
  } catch (error) { return res.status(502).json({ ok: false, error: error.message }); }
};
