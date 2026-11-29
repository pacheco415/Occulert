// A standalone domain word can describe the fleet even if a driver shares it.
// Everyday words that are also common names ("Alerts rose", "rush hour") stay
// allowed on their own; refersToDriver still blocks them used as a name.
const fleetQuestionWords = new Set((
  'driver drivers fleet shift shifts rest break breaks early late morning afternoon evening night weekend weekdays ' +
  'week month day days alert alerts session sessions miles hours long most best average trend trends time price ' +
  'young rich will may june mark chase grant hope grace bill park lane west east north south ' +
  'rose max little short august april dawn summer winter autumn rush drew ford last major read low high total ' +
  'rate fast snow rain'
).split(' '));

module.exports = { fleetQuestionWords };
