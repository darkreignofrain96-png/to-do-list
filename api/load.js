const { prepare, requestGas } = require('./_planner');
module.exports = async (req, res) => {
  if (!prepare(req, res, 'GET')) return;
  try {
    const data = JSON.parse(await requestGas({ method: 'GET' }));
    if (!data || typeof data !== 'object' || Array.isArray(data) || (Object.keys(data).length && !data.goals)) throw new Error('プランナー形式のデータではありません');
    if (data.settings) data.settings = { apiUrl: '', apiToken: '' };
    return res.status(200).json(data);
  } catch (error) { return res.status(502).json({ ok: false, error: 'プランナーの読込に失敗しました。専用GASの設定を確認してください' }); }
};
