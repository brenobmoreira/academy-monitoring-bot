module.exports = function sampleDay(sample, today) {
  const monday = (new Date(today).getUTCDay() + 6) % 7;
  const day = offset => new Date(Date.parse(today) + offset * 86400000).toISOString().slice(0, 10);
  const league = { id: 'turma', name: 'Turma das sete', memberCount: 3, role: 'member' };
  const features = { plan: true, progress: true, checkins: true, leagues: true, customFoods: true, foodPortions: true };
  const catalog = {
    ...sample, today, view: 'workout',
    fav: ['Frango com legumes'], fu: ['g'],
    fv: [[0, 0, 100, 128, 2.5, 28.1, 0.2, null, null]],
  };

  function progress(weeks, empty) {
    const history = [2, 3, 2, 3, 4, 0, 2, 3, 4, 3, 4, Math.min(monday + 1, 2)].slice(-weeks);
    const start = -monday - (weeks - 1) * 7;
    const heatmap = [];
    const weeklyConsistency = history.map((n, i) => {
      const workouts = empty ? 0 : n;
      for (let d = 0; d < 7 && start + i * 7 + d <= 0; d++) {
        heatmap.push({ date: day(start + i * 7 + d), level: d < workouts ? 3 : 0 });
      }
      return { weekStart: day(start + i * 7), workouts, activeDays: workouts, strengthTarget: 4,
        kcalAvg: workouts ? 2110 : 0, proteinAvg: workouts ? 137 : 0, waterAvgL: workouts ? 2.15 : 0 };
    });
    return {
      today, weeks, weeklyConsistency, heatmap,
      streak: { currentDays: empty || monday > 1 ? 0 : monday + 1, bestDays: empty ? 0 : 4, activeToday: !empty && monday <= 1 },
      weightSeries: empty ? [] : [77, 76.8, 76.9, 76.4, 76.3].map((weightKg, i) => ({ date: day(i * 7 - 28), weightKg })),
      measuresSeries: empty ? [] : [{ date: day(-3), waistCm: 83 }],
      prs: empty ? [] : [{ exercise: 'Supino reto', bestKg: 60, bestReps: 8, bestE1rm: 76, date: day(-6) }],
    };
  }

  function detail(month, empty) {
    const [year, m] = month.split('-').map(Number);
    const endDate = new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
    const leaderboard = ['Lia', 'Alex', 'Rafa'].map((displayName, i) => ({
      rank: empty ? 1 : i + 1, displayName, slug: displayName.toLowerCase(), isMe: i === 1,
      role: i ? 'member' : 'owner', totalPoints: empty ? 0 : 320 - 20 * i,
      workoutsCount: empty ? 0 : 6 - i, prCount: 0, activeDays: empty ? 0 : 8,
      breakdown: { workouts: empty ? 0 : 200 - 20 * i, nutrition: empty ? 0 : 80, water: empty ? 0 : 40, streaks: 0, prs: 0 },
    }));
    return { league, season: { month, startDate: month + '-01', endDate, rules: {} }, leaderboard };
  }
  return { catalog, features, league, progress, detail };
};
