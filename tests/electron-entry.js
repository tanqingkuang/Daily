module.exports = process.env.DAILY_TEST_SHOW === "1" ? ["."] : [".", "--daily-quiet-test"];
