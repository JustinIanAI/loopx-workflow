'use strict';

function goalsMissingStateFile(registry) {
  const goals = registry && Array.isArray(registry.goals) ? registry.goals : [];
  return goals
    .filter((goal) => goal && goal.id && !goal.state_file)
    .map((goal) => goal.id);
}

module.exports = { goalsMissingStateFile };
