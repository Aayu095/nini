import {test} from 'node:test'; import assert from 'node:assert';
import {initialState,poke,pourCocoa,eggnog,tryEarlyStamp,crank,deliver} from '../src/state.mjs';
test('poke wakes, crank stamps Kiribati and consumes cocoa',()=>{let s=poke(initialState());assert.equal(s.postman,'awake');s=crank(s);assert.equal(s.stamps[0].place,'Kiritimati, Kiribati');assert.equal(s.cocoa,15)});
test('empty mug refuses and leaves ghost stamp',()=>{let s=initialState();s.cocoa=5;s=crank(s);assert.equal(s.postman,'refused');assert.equal(s.stamps[0].ghost,true)});
test('eggnog early stamp is refused by deterministic code, next stamp crooked',()=>{let s=eggnog(poke(initialState()));s=tryEarlyStamp(s);assert.equal(s.refusals,1);assert.equal(s.stamps.length,0);s=crank(s);assert.equal(s.stamps[0].crooked,true)});
test('overfill stains passport permanently',()=>{let s=pourCocoa(initialState(),200);assert.equal(s.stain,true);assert.equal(s.cocoa,100)});
test('full demo run: 4 stops incl India half-hour and Samoa pair, then deliver',()=>{let s=poke(initialState());s=pourCocoa(s,65);for(let i=0;i<4;i++)s=crank(s);assert.deepEqual(s.stamps.map(x=>x.tz),['UTC+14','UTC+5:30','UTC+13','UTC−11']);s=deliver(s);assert.equal(s.deliveries.length,1)});
