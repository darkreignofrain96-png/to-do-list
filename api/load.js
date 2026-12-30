const { prepare, requestGas } = require('./_planner');
module.exports = async (req, res) => {
  if (!await prepare(req, res, 'GET')) return;
  try {
    const data = JSON.parse(await requestGas({ method: 'GET' }));
    if (data.protocol !== 2 || typeof data.revision !== 'string' || (data.state !== null && !data.state?.goals)) throw new Error('安全な同期に対応した手帳GASへ更新してください');
    if (data.state) data.state.settings = { apiUrl: '', apiToken: '' };
    return res.status(200).json(data);
  } catch (error) { return res.status(502).json({ ok: false, error: error.message }); }
};
