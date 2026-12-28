'use strict';
const manifest = require('./manifest');
const resolver = require('./resolver');
const retireWhen = require('./retire-when');

module.exports = {
  ...manifest,
  ...resolver,
  ...retireWhen,
};
