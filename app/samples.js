(function () {
  'use strict';
  const ingredient = (name, amount, unit) => ({ name, amount, unit });
  const recipes = [
    { id: 'sample-tomato', title: '番茄炒蛋', servings: 2, favorite: true, minutes: 15, difficulty: 'easy', tags: ['家常', '快手'], tools: ['炒锅'],
      ingredients: [ingredient('番茄', '300', 'g'), ingredient('鸡蛋', '3', '个'), ingredient('植物油', '15', 'mL'), ingredient('盐', '1', '小勺')],
      steps: ['番茄切块，鸡蛋打散。', '热锅下油，倒入蛋液，炒至凝固后盛出。', '下番茄炒出汁，倒回鸡蛋，加盐拌匀。'] },
    { id: 'sample-soup', title: '番茄蛋花汤', servings: 2, favorite: false, minutes: 18, difficulty: 'easy', tags: ['家常', '汤'], tools: ['汤锅'],
      ingredients: [ingredient('番茄', '0.2', 'kg'), ingredient('鸡蛋', '1', '个'), ingredient('水', '0.5', 'L'), ingredient('盐', '1/2', '茶匙')],
      steps: ['番茄切小块，鸡蛋打散。', '水烧开后加入番茄，煮至汤色变红。', '边搅拌边倒入蛋液，待蛋花浮起后加盐。'] },
    { id: 'sample-noodles', title: '葱油拌面', servings: 2, favorite: false, minutes: 22, difficulty: 'medium', tags: ['主食'], tools: ['汤锅', '炒锅'],
      ingredients: [ingredient('面条', '200', 'g'), ingredient('小葱', '3', '根'), ingredient('植物油', '2', '大勺'), ingredient('生抽', '1', '大勺')],
      steps: ['小葱切段，放入油中用小火炸至深金色。', '煮熟面条，沥水后拌入葱油和生抽。'] },
    { id: 'sample-avocado', title: '牛油果鸡蛋吐司', servings: 2, favorite: false, minutes: 12, difficulty: 'easy', tags: ['早餐', '快手'], tools: ['平底锅'],
      ingredients: [ingredient('吐司', '2', '片'), ingredient('牛油果', '1/2', '个'), ingredient('鸡蛋', '100', 'g')],
      steps: ['烤脆吐司，把牛油果压成泥后抹在吐司上。', '鸡蛋煎熟后放到吐司上。'] },
  ];

  function addSamples(data, week, core) {
    const missing = recipes.filter((entry) => !data.recipes.some((saved) => saved.id === entry.id));
    const addedMeals = missing.map((entry) => {
      const index = recipes.findIndex((sample) => sample.id === entry.id);
      return { id: `${entry.id}-meal`, date: core.addDays(week, [0, 1, 3, 5][index]),
        slot: ['dinner', 'dinner', 'lunch', 'breakfast'][index], recipeId: entry.id, servings: [4, 2, 2, 2][index], included: true };
    });
    return { ...data, recipes: [...data.recipes, ...missing.map(core.recipe)], meals: [...data.meals, ...addedMeals] };
  }

  const samples = { addSamples };
  if (typeof module !== 'undefined' && module.exports) module.exports = samples;
  else globalThis.GaoSamples = Object.freeze(samples);
})();
