import {describe, it} from 'node:test';
import {strict as assert} from 'node:assert';
import {scrollTarget} from './threadScroll';

describe('report thread scrolling', () => {
  it('puts a new answer at the top of the report with a small margin', () => {
    // container at y=100, scrolled 400px; answer currently at y=700 (600px below the top)
    assert.equal(scrollTarget(100, 500, 400, 700, 300, 'start'), 988);
  });
  it('brings the bottom of the waiting card into view', () => {
    assert.equal(scrollTarget(100, 500, 0, 520, 140, 'end'), 72);
  });
  it('never scrolls above the top', () => {
    assert.equal(scrollTarget(100, 500, 0, 105, 50, 'start'), 0);
  });
});
