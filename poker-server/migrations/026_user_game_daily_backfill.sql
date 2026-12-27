-- 026 用 game_history 里现有的战绩补出 user_game_daily（流水按 |输赢 + 服务费| 估算）
INSERT INTO user_game_daily (day, uid, game, tier, practice, rounds, wins, delta, rake, turnover, last_at)
SELECT DATE(played_at), uid, game, COALESCE(tier, 'normal'), practice,
       COUNT(*), SUM(won), SUM(delta), SUM(rake), SUM(ABS(delta + rake)), MAX(played_at)
  FROM game_history
 GROUP BY DATE(played_at), uid, game, COALESCE(tier, 'normal'), practice
ON DUPLICATE KEY UPDATE rounds = VALUES(rounds);
