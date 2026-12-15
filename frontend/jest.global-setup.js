// The tests run in India's time zone. A time shown in the reader's own time then differs from UTC in the tests, so
// a test cannot pass by accident on a machine that is on UTC (the build server is).
module.exports = async () => {
  process.env.TZ = 'Asia/Kolkata';
};
