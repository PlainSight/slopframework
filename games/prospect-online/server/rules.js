(function() {
	// \0node:crypto
	var randomInt = globalThis.randomInt;
	// src/sim/clubs.ts
	/** The first 16 start in Division 1. */
	var division1 = [
		{
			name: "Mersey Red",
			strength: 14
		},
		{
			name: "Mancunia Blue",
			strength: 14
		},
		{
			name: "Islington Red",
			strength: 13
		},
		{
			name: "Kings Road Blue",
			strength: 13
		},
		{
			name: "Mancunia Red",
			strength: 12
		},
		{
			name: "Seven Sisters",
			strength: 12
		},
		{
			name: "Tyneside",
			strength: 12
		},
		{
			name: "Aston Park",
			strength: 11
		},
		{
			name: "Northgate",
			strength: 11
		},
		{
			name: "Mersey Blue",
			strength: 11
		},
		{
			name: "East End Iron",
			strength: 10
		},
		{
			name: "Kingsferry",
			strength: 10
		},
		{
			name: "Sussex Coast",
			strength: 10
		},
		{
			name: "Trentside",
			strength: 10
		},
		{
			name: "Black Country Gold",
			strength: 9
		},
		{
			name: "Solent Red",
			strength: 9
		}
	];
	/** The other 16 start in Division 2. */
	var division2 = [
		{
			name: "Redmarsh Town",
			strength: 9
		},
		{
			name: "Steel City Red",
			strength: 9
		},
		{
			name: "Eastmoor",
			strength: 8
		},
		{
			name: "Holloway Park",
			strength: 8
		},
		{
			name: "Elland Vale",
			strength: 8
		},
		{
			name: "Wearside",
			strength: 7
		},
		{
			name: "Norfolk Yellow",
			strength: 7
		},
		{
			name: "Stanbury",
			strength: 7
		},
		{
			name: "Teesport",
			strength: 7
		},
		{
			name: "Avon Docks",
			strength: 6
		},
		{
			name: "Thornwick",
			strength: 6
		},
		{
			name: "Potteries",
			strength: 6
		},
		{
			name: "Humber City",
			strength: 6
		},
		{
			name: "Ribble Town",
			strength: 5
		},
		{
			name: "Coldbrook",
			strength: 5
		},
		{
			name: "Severn Vale",
			strength: 5
		}
	];
	/** Every game starts with these. */
	var startingClubs = division1.length + division2.length;
	var places = [
		"Barrowmere",
		"Calderwick",
		"Dunstow",
		"Fenbridge",
		"Garrowby",
		"Hexley",
		"Ivermouth",
		"Kelderby",
		"Larkhill",
		"Marrowdale",
		"Netherby",
		"Oxenford",
		"Pellgate",
		"Quarrendon",
		"Rookhaven",
		"Saltmarsh",
		"Tarnside",
		"Ulverdale",
		"Wexcombe",
		"Yarrowby",
		"Ashmoor",
		"Brackenfield",
		"Cragholme",
		"Dovercroft",
		"Elmsworth",
		"Foxholt",
		"Grelstow",
		"Hartlow",
		"Inglefield",
		"Kirkmoor",
		"Lowmarsh",
		"Millbeck",
		"Northmere",
		"Oakhaven",
		"Priorsgate",
		"Ravensby",
		"Stonecross",
		"Thrushby",
		"Umbermoor",
		"Westmere",
		"Wolvercote",
		"Aldermoor",
		"Birkenholt",
		"Coppergate",
		"Dellbrook",
		"Eastwick",
		"Farrowick",
		"Gorsebrook"
	];
	var laterClubs = [
		"Town",
		"Rovers",
		"Athletic",
		"City",
		"Albion",
		"Wanderers",
		"United",
		"Rangers"
	].flatMap((ending, i) => places.map((place, j) => ({
		name: `${place} ${ending}`,
		strength: i > 0 || j >= 24 ? 3 : j >= 8 ? 4 : 5
	})));
	var clubs = [
		...division1,
		...division2,
		...laterClubs
	];
	// src/sim/tuning.ts
	var tuning = {
		energyPerWeek: 5,
		kickOffHours: [7, 19],
		newPlayersPerDay: 5,
		startSkills: {
			defender: {
				body: 9,
				ball: 7,
				mind: 8
			},
			midfielder: {
				body: 7,
				ball: 9,
				mind: 8
			},
			striker: {
				body: 9,
				ball: 8,
				mind: 7
			}
		},
		growthPerPoint: .05,
		maxSkill: 20,
		slowGrowthFrom: 12,
		firstAge: 16,
		seasons: 3,
		strongestAreaExtra: 1,
		academyStrength: {
			elite: [13, 14],
			established: [10, 10],
			small: [5, 6]
		},
		ordinaryClub: 8,
		coachingPerStrength: .08,
		rivalCurve: .037,
		startTiredness: 25,
		tirednessPerTraining: 5,
		tirednessPerRecovery: -9,
		tiredFrom: 35,
		heavyFrom: 60,
		startTrust: 40,
		trustPerPoint: 5,
		trustSettlesAt: 29,
		trustDrift: .17,
		trustPerRating: 3,
		parRating: 6.5,
		poorBelowPar: 1,
		smallTrustChange: 3,
		trustSafeFrom: 7.5,
		startRival: {
			name: "Callum Reece",
			ability: 8.8,
			form: 6.5,
			trust: 48
		},
		rivalGrowthPerWeek: .034,
		rivalTrustBack: .1,
		rivalSwing: 2,
		rivalSubSwing: .7,
		startForm: 6.5,
		formFromLastMatch: .3,
		pickPerAbility: .8,
		pickPerTrust: .055,
		pickPerForm: .8,
		pickLostPerTiredness: .03,
		pickLuck: 2,
		closeCall: .7,
		subMinute: 65,
		subMomentsMin: 1,
		subMomentsMax: 2,
		subParRating: 6,
		benchRest: 6,
		windowWeek: 16,
		loanWeakest: 5,
		loanStrongest: 2,
		moveTrust: 50,
		loanTrustPerForm: 15,
		transferStep: 2,
		wantedRivalLead: .3,
		wantedRating: 6.9,
		rivalNames: {
			loan: [
				"Tom Hale",
				"Jordan Pike",
				"Kieran Moss"
			],
			transfer: [
				"Marcus Bell",
				"Lewis Grady",
				"Theo Ashdown"
			]
		},
		tiredWeekChance: .14,
		tiredWeekExtra: 22,
		knockChance: .05,
		knockPerTiredness: .006,
		knockSize: 4,
		oddsLostPerKnock: .02,
		pickLostPerKnock: .12,
		scoutChance: .14,
		impressRating: 7,
		scoutTrust: 20,
		rivalOutChance: .06,
		rivalOutFewestWeeks: 2,
		rivalOutMostWeeks: 4,
		rivalOutTrustLost: 6,
		bigMatchFromWeek: 6,
		bigMatchPlaces: 3,
		bigMatchLean: 12,
		bigMatchTrust: 20,
		baseRating: 6,
		averageSkill: 8,
		ratingPerSkill: .25,
		formations: {
			"4-3-3": 35,
			"4-4-2": 25,
			"3-5-2": 15,
			"3-4-3": 15,
			"5-3-2": 10
		},
		smallestSquad: 20,
		biggestSquad: 25,
		squadPerStrength: .4,
		squadSpread: 3,
		peakAtWeakest: 8,
		peakPerStrength: .25,
		peakCurve: .06,
		peakSpread: 1.5,
		peakFrom: 24,
		abilityPerYear: .33,
		declineFrom: 30,
		declinePerYear: .35,
		retireAt: 34,
		starterTrust: 85,
		computerTrustDrift: .06,
		computerSubs: 3,
		ratingPerGoal: .8,
		tradeChance: .5,
		worldSeasons: 22,
		retireFrom: 31,
		growsFullyUntil: 21,
		growthLostPerYear: .125,
		leastGrowth: .25,
		bodyFadesFrom: 29,
		bodyFadesFasterFrom: 32,
		bodyLostPerYear: [.4, .9],
		ballLostPerYear: .3,
		loanUntilAge: 23,
		enoughTeammates: 5,
		firstPlan: {
			training: 1,
			recovery: 1,
			prep: 2,
			manager: 1
		},
		clubsUpAndDown: 2,
		goalsWithoutYou: {
			defender: {
				us: 1.13,
				them: .72,
				usBenched: 1.2,
				themBenched: 1.02
			},
			midfielder: {
				us: .91,
				them: 1.05,
				usBenched: 1.11,
				themBenched: 1.22
			},
			striker: {
				us: .8,
				them: 1.05,
				usBenched: 1.07,
				themBenched: 1.22
			}
		},
		youngUntil: 21,
		mainScorer: 1.8,
		leagueGoals: 1.3,
		goalsFromPlayers: .92,
		goalsFromAttack: .75,
		goalsPerStrength: .15,
		homeBoost: .12,
		stats: {
			mostPossession: 75,
			possessionPerStrength: 2.2,
			possessionAtHome: 1.5,
			possessionSwing: 20,
			shotsPerStrength: .06,
			attackSwing: .5,
			corners: 5.1,
			cornerSwing: .6,
			fouls: 11,
			assisted: .63,
			assistShare: {
				goalkeeper: 0,
				defender: 1,
				midfielder: 2.2,
				striker: 2.8
			},
			passSwing: .45,
			accuracyPerRating: .02,
			accuracySwing: .12,
			each: {
				goalkeeper: {
					saved: 0,
					wide: 0,
					passes: 27,
					accuracy: .57,
					tackles: 0
				},
				defender: {
					saved: .05,
					wide: .33,
					passes: 40,
					accuracy: .79,
					tackles: 1.8
				},
				midfielder: {
					saved: .23,
					wide: .72,
					passes: 46,
					accuracy: .81,
					tackles: 2.1
				},
				striker: {
					saved: .55,
					wide: 1.15,
					passes: 31,
					accuracy: .75,
					tackles: 1
				}
			}
		},
		momentsMin: 3,
		momentsMax: 5,
		oddsPerSkill: .03,
		oddsPerPrep: .06,
		oddsLostPerTiredness: .01
	};
	// \0@oxc-project+runtime@0.164.0/helpers/esm/objectWithoutPropertiesLoose.js
	function _objectWithoutPropertiesLoose(r, e) {
		if (null == r) return {};
		var t = {};
		for (var n in r) if ({}.hasOwnProperty.call(r, n)) {
			if (-1 !== e.indexOf(n)) continue;
			t[n] = r[n];
		}
		return t;
	}
	// \0@oxc-project+runtime@0.164.0/helpers/esm/objectWithoutProperties.js
	function _objectWithoutProperties(e, t) {
		if (null == e) return {};
		var o, r, i = _objectWithoutPropertiesLoose(e, t);
		if (Object.getOwnPropertySymbols) {
			var n = Object.getOwnPropertySymbols(e);
			for (r = 0; r < n.length; r++) o = n[r], -1 === t.indexOf(o) && {}.propertyIsEnumerable.call(e, o) && (i[o] = e[o]);
		}
		return i;
	}
	// \0@oxc-project+runtime@0.164.0/helpers/esm/typeof.js
	function _typeof(o) {
		"@babel/helpers - typeof";
		return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function(o) {
			return typeof o;
		} : function(o) {
			return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o;
		}, _typeof(o);
	}
	// \0@oxc-project+runtime@0.164.0/helpers/esm/toPrimitive.js
	function toPrimitive(t, e) {
		if ("object" != _typeof(t) || !t) return t;
		var r;
		if ("undefined" != typeof Symbol && void 0 !== (r = t[Symbol.toPrimitive])) {
			var i = r.call(t, e || "default");
			if ("object" != _typeof(i)) return i;
			throw new TypeError("@@toPrimitive must return a primitive value.");
		}
		return ("string" === e ? String : Number)(t);
	}
	// \0@oxc-project+runtime@0.164.0/helpers/esm/toPropertyKey.js
	function toPropertyKey(t) {
		var i = toPrimitive(t, "string");
		return "symbol" == _typeof(i) ? i : i + "";
	}
	// \0@oxc-project+runtime@0.164.0/helpers/esm/defineProperty.js
	function _defineProperty(e, r, t) {
		return (r = toPropertyKey(r)) in e ? Object.defineProperty(e, r, {
			value: t,
			enumerable: !0,
			configurable: !0,
			writable: !0
		}) : e[r] = t, e;
	}
	// \0@oxc-project+runtime@0.164.0/helpers/esm/objectSpread2.js
	function ownKeys(e, r) {
		var t = Object.keys(e);
		if (Object.getOwnPropertySymbols) {
			var o = Object.getOwnPropertySymbols(e);
			r && (o = o.filter(function(r) {
				return Object.getOwnPropertyDescriptor(e, r).enumerable;
			})), t.push.apply(t, o);
		}
		return t;
	}
	function _objectSpread2(e) {
		for (var r = 1; r < arguments.length; r++) {
			var t = null != arguments[r] ? arguments[r] : {};
			r % 2 ? ownKeys(Object(t), !0).forEach(function(r) {
				_defineProperty(e, r, t[r]);
			}) : Object.getOwnPropertyDescriptors ? Object.defineProperties(e, Object.getOwnPropertyDescriptors(t)) : ownKeys(Object(t)).forEach(function(r) {
				Object.defineProperty(e, r, Object.getOwnPropertyDescriptor(t, r));
			});
		}
		return e;
	}
	// src/sim/match.ts
	var _excluded$2 = ["goals"];
	/** Seeded random numbers from 0 to 1 (mulberry32), so any match can be replayed exactly. */
	function dice(seed) {
		let state = seed;
		return () => {
			state = state + 0x6d2b79f5 | 0;
			let a = state;
			a = Math.imul(a ^ a >>> 15, a | 1);
			a ^= a + Math.imul(a ^ a >>> 7, a | 61);
			return ((a ^ a >>> 14) >>> 0) / 4294967296;
		};
	}
	/** A random number of goals around an average (Poisson, the usual fit for football scores). */
	function goals(average, roll) {
		const stop = Math.exp(-average);
		let count = 0;
		for (let p = roll(); p > stop; p *= roll()) count++;
		return count;
	}
	/** A score between two teams. `gap` is how much stronger `us` is; the averages are for equal teams. */
	function score(gap, home, usAverage, themAverage, roll) {
		const edge = gap * tuning.goalsPerStrength + (home ? 1 : -1) * tuning.homeBoost;
		return {
			us: goals(usAverage * Math.exp(edge), roll),
			them: goals(themAverage * Math.exp(-edge), roll)
		};
	}
	/** Everything that can happen to you, and the positions it happens to: 12 for each. `odds` is the chance it goes well for an even match on fresh legs. */
	var kinds = [
		{
			who: ["striker"],
			skill: "ball",
			odds: .3,
			good: {
				text: "You got a sight of goal and scored",
				effect: 1.2,
				goal: "us"
			},
			bad: {
				text: "You were clean through but shot wide",
				effect: -.3,
				did: "shot"
			}
		},
		{
			who: ["striker", "midfielder"],
			skill: "ball",
			odds: .4,
			good: {
				text: "Your pass set up a goal",
				effect: .8,
				goal: "us",
				did: "assist"
			},
			bad: {
				text: "Your pass was cut out just as a chance opened up",
				effect: -.2
			}
		},
		{
			who: ["striker", "midfielder"],
			skill: "ball",
			odds: .55,
			good: {
				text: "You beat your marker and won a free kick",
				effect: .4
			},
			bad: {
				text: "You tried to beat your marker and lost the ball",
				effect: -.3
			}
		},
		{
			who: [
				"striker",
				"midfielder",
				"defender"
			],
			skill: "ball",
			odds: .6,
			good: {
				text: "You kept the ball under pressure and started an attack",
				effect: .3
			},
			bad: {
				text: "You gave the ball away and they scored",
				effect: -.6,
				goal: "them"
			}
		},
		{
			who: ["striker"],
			skill: "mind",
			odds: .3,
			good: {
				text: "You saw the cross coming early and scored",
				effect: 1.2,
				goal: "us"
			},
			bad: {
				text: "You arrived too late to reach a cross",
				effect: -.3
			}
		},
		{
			who: ["striker", "midfielder"],
			skill: "mind",
			odds: .55,
			good: {
				text: "You found space and kept an attack going",
				effect: .3
			},
			bad: {
				text: "You strayed offside and an attack broke down",
				effect: -.3
			}
		},
		{
			who: [
				"striker",
				"midfielder",
				"defender"
			],
			skill: "mind",
			odds: .55,
			good: {
				text: "You guessed their pass and won the ball back",
				effect: .4
			},
			bad: {
				text: "You were caught out of position",
				effect: -.3
			}
		},
		{
			who: [
				"striker",
				"midfielder",
				"defender"
			],
			skill: "mind",
			odds: .55,
			good: {
				text: "You stayed calm and picked the right pass",
				effect: .3
			},
			bad: {
				text: "You rushed it and picked the wrong pass",
				effect: -.2
			}
		},
		{
			who: ["striker"],
			skill: "body",
			odds: .3,
			good: {
				text: "You outran the defender and scored",
				effect: 1.2,
				goal: "us"
			},
			bad: {
				text: "A defender beat you to the ball in front of goal",
				effect: -.3
			}
		},
		{
			who: [
				"striker",
				"midfielder",
				"defender"
			],
			skill: "body",
			odds: .6,
			good: {
				text: "You chased back and stopped a certain goal",
				effect: .5
			},
			bad: {
				text: "You couldn't keep up with your man and they scored",
				effect: -.6,
				goal: "them"
			}
		},
		{
			who: ["striker", "midfielder"],
			skill: "body",
			odds: .55,
			good: {
				text: "You held off two defenders to keep the ball",
				effect: .4
			},
			bad: {
				text: "You were pushed off the ball too easily",
				effect: -.3
			}
		},
		{
			who: ["striker", "defender"],
			skill: "body",
			odds: .55,
			good: {
				text: "You won a big header",
				effect: .3
			},
			bad: {
				text: "You lost a header you should have won",
				effect: -.2
			}
		},
		{
			who: ["midfielder"],
			skill: "ball",
			odds: .25,
			good: {
				text: "You scored from the edge of the box",
				effect: 1.2,
				goal: "us"
			},
			bad: {
				text: "Your long shot went well wide",
				effect: -.3,
				did: "shot"
			}
		},
		{
			who: ["midfielder"],
			skill: "ball",
			odds: .5,
			good: {
				text: "Your long pass opened up their defence",
				effect: .4
			},
			bad: {
				text: "Your long pass went straight out of play",
				effect: -.2
			}
		},
		{
			who: ["midfielder"],
			skill: "mind",
			odds: .25,
			good: {
				text: "You made a late run into the box and scored",
				effect: 1.2,
				goal: "us"
			},
			bad: {
				text: "Nobody spotted your late run into the box",
				effect: -.2
			}
		},
		{
			who: ["midfielder"],
			skill: "body",
			odds: .55,
			good: {
				text: "You outworked their midfield and won the ball back",
				effect: .4,
				did: "tackle"
			},
			bad: {
				text: "You ran out of steam and your man got away",
				effect: -.3
			}
		},
		{
			who: ["defender"],
			skill: "ball",
			odds: .55,
			good: {
				text: "You brought the ball out from the back and started an attack",
				effect: .4
			},
			bad: {
				text: "You lost the ball coming out from the back",
				effect: -.3
			}
		},
		{
			who: ["defender"],
			skill: "ball",
			odds: .2,
			good: {
				text: "Your long pass from the back set up a goal",
				effect: .8,
				goal: "us",
				did: "assist"
			},
			bad: {
				text: "Your long pass from the back went straight to them",
				effect: -.2
			}
		},
		{
			who: ["defender"],
			skill: "mind",
			odds: .65,
			good: {
				text: "You read a through ball and cut it out",
				effect: .5
			},
			bad: {
				text: "You missed a through ball and they scored",
				effect: -.6,
				goal: "them"
			}
		},
		{
			who: ["defender"],
			skill: "mind",
			odds: .65,
			good: {
				text: "You stayed with your man at a corner and cleared it",
				effect: .5
			},
			bad: {
				text: "You lost your man at a corner and they scored",
				effect: -.6,
				goal: "them"
			}
		},
		{
			who: ["defender"],
			skill: "body",
			odds: .6,
			good: {
				text: "You won a strong tackle",
				effect: .4,
				did: "tackle"
			},
			bad: {
				text: "You mistimed a tackle and gave away a free kick",
				effect: -.3
			}
		},
		{
			who: ["defender"],
			skill: "body",
			odds: .65,
			good: {
				text: "You threw yourself in front of a shot and blocked it",
				effect: .5
			},
			bad: {
				text: "You couldn't get across in time and they scored",
				effect: -.6,
				goal: "them"
			}
		},
		{
			who: ["defender"],
			skill: "body",
			odds: .2,
			good: {
				text: "You rose highest at a corner and scored",
				effect: 1.2,
				goal: "us"
			},
			bad: {
				text: "You headed over from a corner",
				effect: -.2,
				did: "shot"
			}
		}
	];
	var cameThrough = {
		body: "your pace and strength did it",
		ball: "your ball skills did it",
		mind: "you read the game well"
	};
	var notEnough = {
		body: "they were stronger and quicker than you",
		ball: "their ball skills were a level above yours",
		mind: "they read the game better than you"
	};
	/** The goals you scored yourself, not the ones you set up. */
	var goalsScored = ({ moments }) => moments.filter((m) => m.goal === "us" && m.text.includes("scored")).length;
	var oneDecimal = (n) => Math.round(n * 10) / 10;
	var withoutYou = ({ position, started }) => {
		const others = tuning.goalsWithoutYou[position];
		return started ? {
			us: others.us,
			them: others.them
		} : {
			us: others.usBenched,
			them: others.themBenched
		};
	};
	/** One match with any number of real players on either side. Everyone at a club gets the same score. */
	function playTeams(home, away, seed) {
		const roll = dice(seed);
		const usual = ({ players }, to) => players.reduce((sum, p) => sum + tuning.leagueGoals - withoutYou(p)[to], 0);
		const share = (attack, defence) => {
			const [good, bad] = [usual(attack, "us"), usual(defence, "them")];
			const most = tuning.leagueGoals * tuning.goalsFromPlayers;
			const us = good > 0 ? Math.min(1, Math.max(most - bad, most * tuning.goalsFromAttack) / good) : 1;
			const them = bad > 0 ? Math.min(1, (most - us * good) / bad) : 1;
			return {
				us,
				them,
				rest: tuning.leagueGoals - us * good - them * bad
			};
		};
		const [forHome, forAway] = [share(home, away), share(away, home)];
		const total = score(home.club.strength - away.club.strength, true, forHome.rest, forAway.rest, roll);
		const ours = home.players.map((p) => playMoments(p, away.club, roll, {
			us: forHome.us,
			them: forAway.them
		}));
		const theirs = away.players.map((p) => playMoments(p, home.club, roll, {
			us: forAway.us,
			them: forHome.them
		}));
		const add = (all, to) => all.reduce((sum, m) => sum + m.goals[to], 0);
		const us = total.us + add(ours, "us") + add(theirs, "them");
		const them = total.them + add(ours, "them") + add(theirs, "us");
		const report = (players, opponent, atHome) => (_ref, i) => {
			let { goals } = _ref;
			return _objectSpread2(_objectSpread2({}, _objectWithoutProperties(_ref, _excluded$2)), {}, {
				opponent: opponent.name,
				home: atHome,
				started: players[i].started,
				goalsFor: atHome ? us : them,
				goalsAgainst: atHome ? them : us
			});
		};
		return {
			us,
			them,
			home: ours.map(report(home.players, away.club, true)),
			away: theirs.map(report(away.players, home.club, false))
		};
	}
	/** Your part in a match. `keep` is the share of goal moments to keep, for each end of the pitch. */
	function playMoments(player, opponent, roll, keep = {
		us: 1,
		them: 1
	}) {
		const { position, skills, prep, tiredness, tiredWhy, knock, started } = player;
		const goals = {
			us: 0,
			them: 0
		};
		const average = (skills.body + skills.ball + skills.mind) / 3;
		const start = oneDecimal(tuning.baseRating + (average - tuning.averageSkill) * tuning.ratingPerSkill);
		let rating = start;
		const pool = kinds.filter((k) => k.who.includes(position));
		const [fewest, most] = started ? [tuning.momentsMin, tuning.momentsMax] : [tuning.subMomentsMin, tuning.subMomentsMax];
		const count = fewest + Math.floor(roll() * (most - fewest + 1));
		const cameOn = started ? 0 : tuning.subMinute;
		const minutes = /* @__PURE__ */ new Set();
		while (minutes.size < count) minutes.add(cameOn + 1 + Math.floor(roll() * (90 - cameOn)));
		return {
			start,
			moments: [...minutes].sort((a, b) => a - b).map((minute) => {
				var _kind$good$goal;
				let [kind] = pool.splice(Math.floor(roll() * pool.length), 1);
				const goal = (_kind$good$goal = kind.good.goal) !== null && _kind$good$goal !== void 0 ? _kind$good$goal : kind.bad.goal;
				if (goal && keep[goal] < 1 && roll() >= keep[goal]) {
					const calm = pool.filter((k) => !k.good.goal && !k.bad.goal);
					kind = calm[Math.floor(roll() * calm.length)];
					pool.splice(pool.indexOf(kind), 1);
				}
				const level = (skills[kind.skill] - opponent.strength) * tuning.oddsPerSkill;
				const studied = prep * tuning.oddsPerPrep;
				const tired = Math.max(0, tiredness - tuning.tiredFrom) * tuning.oddsLostPerTiredness;
				const hurt = knock * tuning.oddsLostPerKnock;
				const odds = Math.min(.95, Math.max(.05, kind.odds + level + studied - tired - hurt));
				const luck = roll();
				const good = luck < odds;
				let why;
				if (good) why = luck >= odds - studied ? "you had studied the opponent" : cameThrough[kind.skill];
				else if (luck < odds + tired) why = tiredWhy;
				else if (luck < odds + hurt) why = "your knock held you back";
				else if (luck < odds + tired + hurt) why = "your knock and your tired legs held you back";
				else if (luck < odds - level) why = notEnough[kind.skill];
				else if (luck < odds + (tuning.energyPerWeek - prep) * tuning.oddsPerPrep) why = "more match prep could have changed it";
				else why = "bad luck";
				const outcome = good ? kind.good : kind.bad;
				if (outcome.goal) goals[outcome.goal]++;
				const next = oneDecimal(Math.min(10, Math.max(1, rating + outcome.effect)));
				const effect = oneDecimal(next - rating);
				rating = next;
				return _objectSpread2(_objectSpread2({}, outcome), {}, {
					effect,
					minute,
					why
				});
			}),
			rating,
			goals
		};
	}
	// src/sim/league.ts
	var clubsPerDivision = startingClubs / 2;
	var weeksPerSeason = (clubsPerDivision - 1) * 2;
	var points = (r) => r.won * 3 + r.drawn;
	var goalDifference = (r) => r.scored - r.conceded;
	/** Best first: points, then goal difference, then goals scored. */
	var standings = (rows) => [...rows].sort((a, b) => points(b) - points(a) || goalDifference(b) - goalDifference(a) || b.scored - a.scored || a.club - b.club);
	/** Empty tables. The seed shuffles the clubs, so each season has its own fixture order. */
	function emptyTables(divisions, seed) {
		const roll = dice(seed);
		return divisions.map((ids) => {
			const left = [...ids];
			return ids.map(() => {
				const [club] = left.splice(Math.floor(roll() * left.length), 1);
				return {
					club,
					won: 0,
					drawn: 0,
					lost: 0,
					scored: 0,
					conceded: 0
				};
			});
		});
	}
	var firstTables = (seed) => {
		const ids = Array.from({ length: startingClubs }, (_, id) => id);
		return emptyTables([ids.slice(0, clubsPerDivision), ids.slice(clubsPerDivision)], seed);
	};
	/**
	* Who meets whom in a week, as [home, away] places in a division's rows.
	* The standard circle method: one club stays put and the rest rotate around it. The second half swaps venues.
	*/
	function makePairs(week) {
		const last = clubsPerDivision - 1;
		const secondHalf = week > last;
		const round = (week - 1 + (secondHalf ? 1 : 0)) % last;
		return Array.from({ length: clubsPerDivision / 2 }, (_, i) => {
			const a = (round + i) % last;
			const b = i === 0 ? last : (round - i + last) % last;
			return (i === 0 ? round : i) % 2 === 1 !== secondHalf ? [a, b] : [b, a];
		});
	}
	var rounds = Array.from({ length: weeksPerSeason }, (_, i) => makePairs(i + 1));
	var pairs = (week) => rounds[week - 1];
	/** 0 for Division 1, 1 for Division 2 and so on, or -1 for a club that isn't in a league yet. */
	var myDivision = (tables, myClub) => tables.findIndex((rows) => rows.some((r) => r.club === myClub));
	/** Your match in a given week. The page shows it before you spend your energy. */
	function myFixture(tables, myClub, week) {
		const rows = tables[myDivision(tables, myClub)];
		for (const [h, a] of pairs(week)) {
			const [home, away] = [rows[h].club, rows[a].club];
			if (home === myClub) return {
				club: away,
				opponent: clubs[away],
				home: true
			};
			if (away === myClub) return {
				club: home,
				opponent: clubs[home],
				home: false
			};
		}
		throw new Error(`No fixture in week ${week}`);
	}
	function addResult(row, scored, conceded) {
		return {
			club: row.club,
			won: row.won + Number(scored > conceded),
			drawn: row.drawn + Number(scored === conceded),
			lost: row.lost + Number(scored < conceded),
			scored: row.scored + scored,
			conceded: row.conceded + conceded
		};
	}
	/** A match between two clubs with no real players in it. */
	var usualScore = (home, away, roll) => score(clubs[home].strength - clubs[away].strength, true, tuning.leagueGoals, tuning.leagueGoals, roll);
	/** Plays one division's week. `result` gives each score from the home side's view. */
	function playDivision(rows, week, result) {
		const next = [...rows];
		for (const [h, a] of pairs(week)) {
			const { us, them } = result(rows[h].club, rows[a].club);
			next[h] = addResult(rows[h], us, them);
			next[a] = addResult(rows[a], them, us);
		}
		return next;
	}
	/** A new division of the next 16 clubs, added at the bottom with the season so far already played. Null when there are no clubs left to add. */
	function newDivision(tables, week, seed) {
		const first = tables.length * clubsPerDivision;
		if (first + clubsPerDivision > clubs.length) return null;
		let [rows] = emptyTables([Array.from({ length: clubsPerDivision }, (_, i) => first + i)], seed);
		const roll = dice(seed + 1);
		for (let w = 1; w < week; w++) rows = playDivision(rows, w, (home, away) => usualScore(home, away, roll));
		return rows;
	}
	/** Which clubs swap between a division and the one below it, if the season ended now. */
	function movers(tables, upper = 0) {
		const [first, second] = [tables[upper], tables[upper + 1]].map((rows) => standings(rows).map((r) => r.club));
		return {
			up: second.slice(0, tuning.clubsUpAndDown),
			down: first.slice(-tuning.clubsUpAndDown)
		};
	}
	/** Next season's tables, after promotion and relegation. */
	function nextTables(tables, seed) {
		const divisions = tables.map((rows) => rows.map((r) => r.club));
		for (let upper = 0; upper + 1 < tables.length; upper++) {
			const { up, down } = movers(tables, upper);
			divisions[upper] = [...divisions[upper].filter((c) => !down.includes(c)), ...up];
			divisions[upper + 1] = [...divisions[upper + 1].filter((c) => !up.includes(c)), ...down];
		}
		return emptyTables(divisions, seed);
	}
	function ordinal(n) {
		return `${n}${!(n % 100 >= 11 && n % 100 <= 13) && [
			"",
			"st",
			"nd",
			"rd"
		][n % 10] || "th"}`;
	}
	// src/sim/academy.ts
	var academies = [
		"elite",
		"established",
		"small"
	];
	var aboveEastmoor = (club) => clubs[club].strength - tuning.ordinaryClub;
	/** How much faster or slower than usual players grow here. Stronger clubs have better coaching. */
	var coaching = (club) => 1 + aboveEastmoor(club) * tuning.coachingPerStrength;
	/** How much better a rival at this club gets each week. */
	var rivalGrowth = (club) => tuning.rivalGrowthPerWeek * coaching(club);
	/** The player you'll compete with on your first day. Stronger clubs have better ones. */
	var firstRival = (club) => {
		const gap = aboveEastmoor(club);
		return _objectSpread2(_objectSpread2({}, tuning.startRival), {}, { ability: tuning.startRival.ability + gap * Math.abs(gap) * tuning.rivalCurve });
	};
	// src/sim/situation.ts
	var ordinary = {
		now: "none",
		next: "none",
		knock: 0,
		rivalOut: 0
	};
	/** How much of a knock you still carry at kick-off, after this week's recovery. */
	var knockAtKickOff = ({ situation, split }) => Math.max(0, situation.knock - split.recovery);
	function bookEvent(tables, myClub, week, roll) {
		if (week > weeksPerSeason) return "none";
		const { club } = myFixture(tables, myClub, week);
		const place = standings(tables[myDivision(tables, myClub)]).findIndex((r) => r.club === club) + 1;
		if (week >= tuning.bigMatchFromWeek && place <= tuning.bigMatchPlaces) return "big";
		const luck = roll();
		if (luck < tuning.scoutChance) return "scout";
		return luck < tuning.scoutChance + tuning.tiredWeekChance ? "tired" : "none";
	}
	/** The situation a week later. `career` still has the week just played, `tables` has its results. */
	function nextSituation(career, tables, kickOff, roll) {
		const { next, knock, rivalOut } = career.situation;
		const hurtChance = tuning.knockChance + Math.max(0, kickOff - tuning.tiredFrom) * tuning.knockPerTiredness;
		const [hurt, rivalHurt] = [roll() < hurtChance, roll() < tuning.rivalOutChance];
		return {
			now: next,
			next: bookEvent(tables, career.club, career.week + 2, roll),
			knock: knock > 0 ? Math.max(0, knockAtKickOff(career) - 1) : hurt ? tuning.knockSize : 0,
			rivalOut: rivalOut > 0 ? rivalOut - 1 : rivalHurt ? tuning.rivalOutFewestWeeks + Math.floor(roll() * (tuning.rivalOutMostWeeks - tuning.rivalOutFewestWeeks + 1)) : 0
		};
	}
	/** Joining a club halfway through a week: your legs and your knock come with you, the fixtures and the rival are new. */
	function situationAfterMove(career, club) {
		const roll = dice(career.seed + career.season * 32452843);
		const { now, knock } = career.situation;
		const booked = bookEvent(career.tables, club, career.week, roll);
		return {
			now: now === "tired" ? now : booked === "tired" ? "none" : booked,
			next: bookEvent(career.tables, club, career.week + 1, roll),
			knock,
			rivalOut: 0
		};
	}
	// src/sim/selection.ts
	var ability = ({ skills }) => (skills.body + skills.ball + skills.mind) / 3;
	/** The manager's view of you this week. Time you spend with them counts straight away. */
	var trustAtSelection = (career) => Math.min(100, career.trust + career.split.manager * tuning.trustPerPoint);
	/** The manager's view of your rival. It goes up for a big match, but not in the shared world. */
	var rivalTrust = (career) => Math.min(100, career.rival.trust + (career.situation.now === "big" && !inWorld(career) ? tuning.bigMatchLean : 0));
	var legsCost = (tiredness) => Math.max(0, tiredness - tuning.tiredFrom) * tuning.pickLostPerTiredness;
	/** Everything the manager looks at, added up. The shared world picks whole teams with it. */
	var standing = ({ ability, trust, form, person }) => ability * tuning.pickPerAbility + trust * tuning.pickPerTrust + form * tuning.pickPerForm - (person ? legsCost(person.tiredness) + person.knock * tuning.pickLostPerKnock : 0);
	/** How far you are ahead of your rival on each thing the manager looks at. Below 0 means behind. */
	function factors(career) {
		var _career$rival$person;
		const { tiredness, knock } = (_career$rival$person = career.rival.person) !== null && _career$rival$person !== void 0 ? _career$rival$person : {
			tiredness: 0,
			knock: 0
		};
		return {
			ability: (ability(career) - career.rival.ability) * tuning.pickPerAbility,
			trust: (trustAtSelection(career) - rivalTrust(career)) * tuning.pickPerTrust,
			form: (career.form - career.rival.form) * tuning.pickPerForm,
			legs: legsCost(tiredness) - legsCost(tirednessAtKickOff(career)),
			knock: (knock - knockAtKickOff(career)) * tuning.pickLostPerKnock
		};
	}
	var lead = (career) => Object.values(factors(career)).reduce((sum, n) => sum + n, 0);
	function explainPick(career, started) {
		const rivalName = career.rival.name;
		const [he, him] = career.rival.person ? ["they are", "them"] : ["he is", "him"];
		if (career.situation.rivalOut > 0) return `You started: ${rivalName} is injured`;
		const ahead = lead(career);
		const result = started ? `You started ahead of ${rivalName}` : `You were on the bench and ${rivalName} started`;
		if (started !== ahead > 0 || ahead === 0) return `${result}: it was close, and the manager ${started ? "took a chance on you" : `went with ${him} this time`}`;
		const big = career.situation.now === "big" && !inWorld(career) ? " for a big match" : "";
		const reasons = started ? {
			ability: "you are the better player",
			trust: "the manager trusts you more",
			form: "you are in better form",
			legs: "your legs were fresh",
			knock: "you were fit"
		} : {
			ability: `${he} the better player`,
			trust: `the manager trusts ${him} more${big}`,
			form: `${he} in better form`,
			legs: `your legs were ${legs(tirednessAtKickOff(career))}`,
			knock: "you were carrying a knock"
		};
		const side = started ? 1 : -1;
		return `${result}: ${Object.entries(factors(career)).filter(([, n]) => n * side > 0).sort(([, a], [, b]) => (b - a) * side).slice(0, 2).map(([factor]) => reasons[factor]).join(" and ")}`;
	}
	/** Your biggest gap to your rival going into next week, and where to spend energy to close it. */
	function advice(career) {
		const rivalName = career.rival.name;
		if (career.situation.rivalOut > 0) return {
			spend: null,
			text: `Next week: ${rivalName} is injured, so you start whatever you do`
		};
		const [he, him] = career.rival.person ? ["they are", "them"] : ["he is", "him"];
		const rested = _objectSpread2(_objectSpread2({}, career), {}, { split: {
			training: 0,
			recovery: 0,
			prep: 0,
			manager: 0
		} });
		const [factor, gap] = Object.entries(factors(rested)).sort(([, a], [, b]) => a - b)[0];
		if (gap >= 0) return {
			spend: null,
			text: `Next week: you are ahead of ${rivalName} on everything the manager looks at`
		};
		const soonest = career.tiredness > tuning.tiredFrom || career.situation.knock > 0 ? "Recovery" : career.trust < 100 ? "Time with the manager" : "Match prep";
		const help = {
			ability: {
				spend: "training",
				text: `${he} the better player. Training closes that over many weeks. ${soonest} helps soonest`
			},
			trust: {
				spend: "manager",
				text: `the manager trusts ${him} more. Time with the manager helps straight away`
			},
			form: {
				spend: "prep",
				text: `${he} in better form. Match prep helps you play well and catch up${soonest === "Match prep" ? "" : `. ${soonest} helps soonest`}`
			},
			knock: {
				spend: "recovery",
				text: "you are carrying a knock. Recovery helps straight away"
			},
			legs: {
				spend: "recovery",
				text: "your legs are tired. Recovery helps straight away"
			}
		};
		return {
			spend: help[factor].spend,
			text: `Your biggest gap now: ${help[factor].text}`
		};
	}
	// src/sim/week.ts
	var positions = [
		"defender",
		"midfielder",
		"striker"
	];
	var skillNames = {
		body: "Body",
		ball: "Ball skills",
		mind: "Reading the game"
	};
	/** The ready-made player from before you could make your own. The balance tests still use him. */
	var danny = {
		name: "Danny Marsh",
		position: "striker",
		strongest: null,
		club: 18
	};
	var newRecord = (season, club, skills) => ({
		season,
		clubs: [club],
		skills,
		matches: 0,
		starts: 0,
		ratings: 0,
		choice: null,
		finished: null
	});
	/** Your strongest area starts higher and the others lower, so nobody starts better overall. */
	function firstSkills({ position, strongest }) {
		const skills = _objectSpread2({}, tuning.startSkills[position]);
		if (strongest) for (const skill of Object.keys(skills)) skills[skill] += skill === strongest ? tuning.strongestAreaExtra : -tuning.strongestAreaExtra / 2;
		return skills;
	}
	function newCareer(seed, you = danny) {
		var _you$strongest;
		const skills = firstSkills(you);
		return {
			version: 8,
			seed,
			season: 1,
			week: 1,
			tables: firstTables(seed),
			name: you.name,
			club: you.club,
			position: you.position,
			skills,
			tiredness: tuning.startTiredness,
			trust: tuning.startTrust,
			form: tuning.startForm,
			rival: firstRival(you.club),
			situation: ordinary,
			focus: (_you$strongest = you.strongest) !== null && _you$strongest !== void 0 ? _you$strongest : "ball",
			split: {
				training: 0,
				recovery: 0,
				prep: 0,
				manager: 0
			},
			lastReport: null,
			history: [newRecord(1, you.club, skills)],
			scouted: 0,
			parent: null,
			best: null
		};
	}
	/** Form after a match: mostly what it was, nudged towards the latest rating. */
	var newForm = (form, rating) => form + (rating - form) * tuning.formFromLastMatch;
	var clamp = (n, min, max) => Math.min(max, Math.max(min, n));
	var pointsLeft = (split) => tuning.energyPerWeek - split.training - split.recovery - split.prep - split.manager;
	/** How tired you will be at kick-off with this split. The page shows it before you commit. */
	var tirednessAtKickOff = (career) => clamp(career.tiredness + career.split.training * tuning.tirednessPerTraining + career.split.recovery * tuning.tirednessPerRecovery, 0, 100);
	function legs(tiredness) {
		if (tiredness >= tuning.heavyFrom) return "heavy";
		return tiredness > tuning.tiredFrom ? "tired" : "fresh";
	}
	var seasonOver = (career) => career.week > weeksPerSeason;
	var inWorld = (career) => career.seasons !== void 0;
	var lastSeason = (career) => {
		var _career$seasons;
		return career.season >= ((_career$seasons = career.seasons) !== null && _career$seasons !== void 0 ? _career$seasons : tuning.seasons);
	};
	var careerOver = (career) => seasonOver(career) && lastSeason(career);
	/** You have a birthday every summer. */
	var age = (career) => tuning.firstAge + career.season - (seasonOver(career) ? 0 : 1);
	/** What another birthday takes away: the body first, then ball skills. */
	function fade(skills, years) {
		if (years < tuning.bodyFadesFrom) return skills;
		const old = years >= tuning.bodyFadesFasterFrom;
		return _objectSpread2(_objectSpread2({}, skills), {}, {
			body: Math.max(1, skills.body - tuning.bodyLostPerYear[Number(old)]),
			ball: Math.max(1, skills.ball - (old ? tuning.ballLostPerYear : 0))
		});
	}
	/** Moves clubs up and down and starts the next season. Loans end and injuries heal over the summer. */
	function nextSeason(ended, tables) {
		if (!seasonOver(ended)) throw new Error("The season is not over yet");
		const career = endLoan(ended);
		const season = career.season + 1;
		const skills = fade(career.skills, age(ended));
		return _objectSpread2(_objectSpread2({}, career), {}, {
			season,
			week: 1,
			skills,
			situation: ordinary,
			tables: tables !== null && tables !== void 0 ? tables : nextTables(career.tables, career.seed + season * 104729),
			lastReport: null,
			history: [...career.history, newRecord(season, career.club, skills)]
		});
	}
	/** Your week up to kick-off: what training did, and the player who turns up for the match. */
	function beforeMatch(career) {
		if (seasonOver(career)) throw new Error("The season is over");
		const { split, focus } = career;
		if (Object.values(split).some((n) => !Number.isInteger(n) || n < 0) || pointsLeft(split) !== 0) throw new Error(`Split must use exactly ${tuning.energyPerWeek} points`);
		const coached = coaching(career.club);
		const young = clamp(1 - (age(career) - tuning.growsFullyUntil) * tuning.growthLostPerYear, tuning.leastGrowth, 1);
		const slowed = Math.min(1, (tuning.maxSkill - career.skills[focus]) / (tuning.maxSkill - tuning.slowGrowthFrom));
		const grown = Math.min(tuning.maxSkill, career.skills[focus] + split.training * tuning.growthPerPoint * coached * slowed * young);
		const growth = grown - career.skills[focus];
		const skills = _objectSpread2(_objectSpread2({}, career.skills), {}, { [focus]: grown });
		const kickOff = tirednessAtKickOff(career);
		const knock = knockAtKickOff(career);
		const cause = split.recovery === 0 ? split.training > 0 ? "you trained and skipped recovery" : "you skipped recovery" : "you were still worn out from earlier weeks";
		return {
			player: {
				club: clubs[career.club],
				position: career.position,
				skills,
				prep: split.prep,
				tiredness: kickOff,
				tiredWhy: `${cause}, so your legs were ${legs(kickOff)}`,
				knock
			},
			growth,
			slowed
		};
	}
	/** Your own luck this week. */
	var weekSeed = (career) => career.seed + ((career.season - 1) * weeksPerSeason + career.week) * 7919;
	/** What the match and your week changed. `tables` already has this week's results. */
	function afterMatch(career, { player, growth, slowed }, why, match, tables, roll) {
		var _record$goals;
		const { split, focus } = career;
		const { skills, tiredness: kickOff } = player;
		const { started } = match;
		const { now, rivalOut } = career.situation;
		const rivalName = career.rival.name;
		const drift = Math.round((tuning.trustSettlesAt - career.trust) * tuning.trustDrift);
		const par = started ? tuning.parRating : tuning.subParRating;
		const earned = match.rating >= par;
		const fromTime = (earned ? split.manager * tuning.trustPerPoint : 0) + drift;
		const fromMatch = Math.round((match.rating - par) * tuning.trustPerRating);
		const impressed = match.rating >= tuning.impressRating;
		const bonus = !impressed ? 0 : now === "scout" ? tuning.scoutTrust : now === "big" && started ? tuning.bigMatchTrust : 0;
		const least = match.rating >= tuning.trustSafeFrom ? career.trust : 0;
		const trust = clamp(career.trust + fromTime + fromMatch + bonus, least, 100);
		const rivalRating = clamp(tuning.baseRating + (career.rival.ability - tuning.averageSkill) * tuning.ratingPerSkill + (roll() + roll() - 1) * (started ? tuning.rivalSubSwing : tuning.rivalSwing), 1, 10);
		const { trust: his } = career.rival;
		const rival = inWorld(career) ? career.rival : rivalOut > 0 ? _objectSpread2(_objectSpread2({}, career.rival), {}, { trust: Math.max(0, his - (impressed ? tuning.rivalOutTrustLost : 0)) }) : _objectSpread2(_objectSpread2({}, career.rival), {}, {
			ability: Math.min(tuning.maxSkill, career.rival.ability + rivalGrowth(career.club)),
			form: newForm(career.rival.form, rivalRating),
			trust: Math.min(tuning.startRival.trust, Math.ceil(his + (tuning.startRival.trust - his) * tuning.rivalTrustBack))
		});
		const tiredness = clamp(kickOff - (started ? 0 : tuning.benchRest), 0, 100);
		const changes = [];
		if (growth > 0) changes.push(`${skillNames[focus]} grew by ${growth.toFixed(2)}${slowed < 1 ? ". The better it gets, the slower it grows" : ""}`);
		else if (split.training === 0) changes.push("You didn't train, so nothing grew");
		else changes.push(`${skillNames[focus]} is already as good as it gets`);
		const tiredChange = tiredness - career.tiredness;
		if (tiredChange > 0) changes.push("You are more tired than last week");
		else if (tiredChange < 0) changes.push("You are fresher than last week");
		if (!started) changes.push("Coming on late saved your legs a little");
		if (now === "scout") changes.push(impressed ? "The scout liked what he saw and told the manager" : `The scout left without a word: you needed ${tuning.impressRating} or better`);
		const poor = match.rating <= par - tuning.poorBelowPar;
		const size = `${Math.abs(trust - career.trust) <= tuning.smallTrustChange ? "a little " : ""}`;
		const numbers = `(${career.trust} to ${trust})`;
		if (trust > career.trust) {
			const why = bonus > 0 ? now === "scout" ? "you impressed the scout" : "you showed up in a big match" : fromMatch > fromTime ? "you played well" : earned && split.manager > 0 ? "you put time in with them" : "they are giving you another chance";
			changes.push(`The manager trusts you ${size}more ${numbers}: ${why}`);
		} else if (trust < career.trust) {
			const why = !earned && split.manager > 0 ? poor ? started ? "you talked your way in, then played poorly" : "you asked for a chance, then played poorly when you came on" : `your time with them didn't count this week, as you needed a rating of ${par.toFixed(1)}${started ? "" : " off the bench"}` : fromMatch < fromTime ? poor ? "you played poorly" : "you played just below what they expect" : "you didn't put enough time in with them";
			changes.push(`The manager trusts you ${size}less ${numbers}: ${why}`);
		}
		if (rivalOut > 0 && impressed && !inWorld(career)) changes.push(`The manager is starting to see the team without ${rivalName}`);
		const record = career.history[career.history.length - 1];
		const division = myDivision(tables, career.club);
		const played = _objectSpread2(_objectSpread2({}, career), {}, {
			history: [...career.history.slice(0, -1), _objectSpread2(_objectSpread2(_objectSpread2({}, record), {}, {
				matches: record.matches + 1,
				starts: record.starts + Number(started),
				ratings: record.ratings + match.rating
			}, inWorld(career) && { goals: ((_record$goals = record.goals) !== null && _record$goals !== void 0 ? _record$goals : 0) + goalsScored(match) }), {}, { finished: career.week < weeksPerSeason ? null : {
				division,
				place: standings(tables[division]).findIndex((r) => r.club === career.club) + 1
			} })],
			scouted: career.scouted + Number(now === "scout" && impressed),
			best: career.best && career.best.match.rating >= match.rating ? career.best : {
				season: career.season,
				club: career.club,
				match
			},
			week: career.week + 1,
			tables,
			skills,
			tiredness,
			trust,
			form: newForm(career.form, match.rating),
			rival
		});
		const situation = seasonOver(played) ? ordinary : nextSituation(career, tables, kickOff, dice(weekSeed(career) + 3));
		const next = _objectSpread2(_objectSpread2({}, played), {}, {
			situation,
			tiredness: clamp(tiredness + (situation.now === "tired" ? tuning.tiredWeekExtra : 0), 0, 100)
		});
		const before = career.situation.knock;
		if (before === 0 && situation.knock > 0) changes.push(`You picked up a knock${kickOff > tuning.tiredFrom ? ": tired legs made it more likely" : ""}`);
		else if (before > 0 && !seasonOver(played)) changes.push(situation.knock === 0 ? "Your knock has healed" : `Your knock still needs ${situation.knock} recovery`);
		return _objectSpread2(_objectSpread2({}, next), {}, { lastReport: {
			week: career.week,
			match,
			selection: [why, advice(next).text],
			changes
		} });
	}
	// src/sim/balance.ts
	/** All 56 ways to spend 5 points. */
	var splits = [];
	for (let training = 0; training <= 5; training++) for (let recovery = 0; training + recovery <= 5; recovery++) for (let prep = 0; training + recovery + prep <= 5; prep++) splits.push({
		training,
		recovery,
		prep,
		manager: 5 - training - recovery - prep
	});
	/** Weighs up legs, trust, injuries and next week together, rather than following the headline. */
	var planner = ({ situation, tiredness, trust }) => {
		const { now, next, knock, rivalOut } = situation;
		const split = {
			training: 0,
			recovery: 0,
			prep: 0,
			manager: 0
		};
		let left = tuning.energyPerWeek;
		const spend = (on, most) => {
			const n = Math.min(left, Math.max(0, most));
			split[on] += n;
			left -= n;
		};
		const chance = now === "scout" || now === "big";
		spend("recovery", Math.ceil((tiredness - (next === "tired" ? 15 : 35)) / -tuning.tirednessPerRecovery));
		spend("recovery", Math.min(knock, chance ? 3 : 5) - split.recovery);
		if (rivalOut === 0) spend("manager", now === "big" ? trust < 75 ? 3 : 1 : trust < 55 ? 1 : 0);
		if (chance) spend("prep", 5);
		if (next === "big" && rivalOut < 2) spend("manager", 1);
		spend("training", 3);
		spend(tiredness > 20 ? "recovery" : "prep", 5);
		return split;
	};
	// src/sim/moves.ts
	var thisSeason = (career) => career.history[career.history.length - 1];
	/** Whether you have offers to answer before this week can be played. */
	var windowOpen = (career) => career.summer === true || career.week === tuning.windowWeek && thisSeason(career).choice === null;
	/** The computer player you'd compete with at a club now, who has been improving as long as you have. */
	function computerRival(career, club) {
		const rival = firstRival(club);
		const weeks = (career.season - 1) * weeksPerSeason + career.week - 1;
		return _objectSpread2(_objectSpread2({}, rival), {}, { ability: Math.min(tuning.maxSkill, rival.ability + weeks * rivalGrowth(club)) });
	}
	/** Your answer: an offer, or null to stay. */
	function decide(career, offer) {
		var _offer$rival;
		if (!windowOpen(career)) throw new Error("There is no decision to make");
		const record = thisSeason(career);
		const answer = (choice, joined) => _objectSpread2({
			scouted: 0,
			history: [...career.history.slice(0, -1), career.summer && choice !== "loan" ? _objectSpread2(_objectSpread2({}, record), {}, { clubs: joined.length > 0 ? joined : record.clubs }) : _objectSpread2(_objectSpread2({}, record), {}, {
				choice,
				clubs: [...record.clubs, ...joined]
			})]
		}, career.summer && { summer: false });
		if (!offer) return _objectSpread2(_objectSpread2({}, career), answer("stay", []));
		const { move, club } = offer;
		const rival = computerRival(career, club);
		const bigger = move === "transfer" && clubs[club].strength > clubs[career.club].strength;
		const names = tuning.rivalNames[move];
		return _objectSpread2(_objectSpread2(_objectSpread2({}, career), answer(move, [club])), {}, {
			club,
			trust: tuning.moveTrust,
			rival: (_offer$rival = offer.rival) !== null && _offer$rival !== void 0 ? _offer$rival : _objectSpread2(_objectSpread2({}, rival), {}, {
				name: names[(career.season - 1) % names.length],
				ability: bigger ? Math.min(rival.ability, ability(career) + tuning.wantedRivalLead) : rival.ability
			}),
			situation: situationAfterMove(career, club),
			parent: move === "loan" ? {
				club: career.club,
				trust: career.trust,
				rival: career.rival
			} : null
		});
	}
	var weeksLeft = weeksPerSeason - tuning.windowWeek + 1;
	/** Back to your own club in the summer, if you were on loan. */
	function endLoan(career) {
		if (!career.parent) return career;
		const { club, trust, rival } = career.parent;
		return _objectSpread2(_objectSpread2({}, career), {}, {
			club,
			parent: null,
			trust: Math.min(100, Math.max(0, Math.round(trust + (career.form - tuning.startForm) * tuning.loanTrustPerForm))),
			rival: _objectSpread2(_objectSpread2({}, rival), {}, {
				ability: Math.min(tuning.maxSkill, rival.ability + weeksLeft * rivalGrowth(club)),
				trust: tuning.startRival.trust
			})
		});
	}
	// src/sim/missed.ts
	var keep = {
		recent: 5,
		news: 12
	};
	var none = {
		upTo: 0,
		matches: 0,
		won: 0,
		lost: 0,
		started: 0,
		ratings: 0,
		recent: [],
		news: []
	};
	/** Adds the week between two versions of the same career. `number` is the match's place in the world's history, and `atClub` is the big news there. */
	function addWeek(missed = none, before, after, number, atClub = [], won = []) {
		const { week, match } = after.lastReport;
		const { home, opponent, goalsFor, goalsAgainst, rating, started } = match;
		const news = [];
		const say = (what, text) => news.push({
			what,
			text: `Season ${before.season}, week ${week}: ${text}`
		});
		if (windowOpen(before)) say("stayed", `you didn't answer your offers in time, so you stayed at ${clubs[before.club].name}.`);
		if (before.situation.knock === 0 && after.situation.knock > 0) say("knock", "you picked up a knock.");
		for (const text of atClub) say("club", text);
		const ended = after.history[before.history.length - 1].finished;
		if (ended) {
			const at = before.club;
			say("season", `the season ended, and ${clubs[at].name} finished ${ordinal(ended.place)} in Division ${ended.division + 1}.${after.club === at ? "" : ` Your loan is over, so you're back at ${clubs[after.club].name}.`}`);
		}
		for (const award of won) say("award", `you won ${award}!`);
		if (careerOver(after)) say("over", "you played your last match and retired.");
		return {
			upTo: number,
			matches: missed.matches + 1,
			won: missed.won + Number(goalsFor > goalsAgainst),
			lost: missed.lost + Number(goalsFor < goalsAgainst),
			started: missed.started + Number(started),
			ratings: missed.ratings + rating,
			recent: [...missed.recent, {
				week,
				match: {
					home,
					opponent,
					goalsFor,
					goalsAgainst,
					rating,
					started
				}
			}].slice(-keep.recent),
			news: [...missed.news, ...news].slice(-keep.news)
		};
	}
	// src/sim/squads.ts
	var roles = ["goalkeeper", ...positions];
	/** Every club was like this before Bucket 19, and stays like it until its next summer. */
	var usualSetup = {
		formation: "4-3-3",
		places: {
			goalkeeper: 2,
			defender: 8,
			midfielder: 6,
			striker: 6
		}
	};
	/** How many of a role start each match. */
	var startersFor = (role, formation = usualSetup.formation) => role === "goalkeeper" ? 1 : Number(formation.split("-")[positions.indexOf(role)]);
	/** The same club in the same world always gets the same one. */
	function newSetup(club, seed) {
		var _all$find;
		const roll = dice(seed + club * 67867967 + 5);
		const all = Object.keys(tuning.formations);
		let left = roll() * all.reduce((sum, f) => sum + tuning.formations[f], 0);
		const formation = (_all$find = all.find((f) => (left -= tuning.formations[f]) < 0)) !== null && _all$find !== void 0 ? _all$find : usualSetup.formation;
		const wanted = tuning.smallestSquad + (clubs[club].strength - 5) * tuning.squadPerStrength + (roll() - .5) * tuning.squadSpread;
		const size = Math.min(tuning.biggestSquad, Math.max(tuning.smallestSquad, Math.round(wanted)));
		const places = {
			goalkeeper: size >= 24 ? 3 : 2,
			defender: 0,
			midfielder: 0,
			striker: 0
		};
		for (const role of positions) places[role] = startersFor(role, formation) + 1;
		const cover = (role) => places[role] / startersFor(role, formation);
		while (roles.reduce((sum, role) => sum + places[role], 0) < size) places[positions.reduce((a, b) => cover(b) < cover(a) ? b : a)]++;
		return {
			formation,
			places
		};
	}
	var firstNames = [
		"Alfie",
		"Amari",
		"Barney",
		"Callum",
		"Conrad",
		"Dean",
		"Dermot",
		"Ellis",
		"Emeka",
		"Finn",
		"Gareth",
		"Gethin",
		"Harvey",
		"Hugo",
		"Idris",
		"Isaac",
		"Jamal",
		"Jonty",
		"Kieran",
		"Kofi",
		"Leon",
		"Lorcan",
		"Mason",
		"Milo",
		"Nathan",
		"Niall",
		"Osian",
		"Owen",
		"Perry",
		"Quincy",
		"Reece",
		"Rohan",
		"Stefan",
		"Sunil",
		"Tariq",
		"Toby",
		"Umar",
		"Vince",
		"Wesley",
		"Zane"
	];
	var lastNames = [
		"Ashdown",
		"Attwater",
		"Birkett",
		"Brackley",
		"Cawley",
		"Cleasby",
		"Drummond",
		"Dunnock",
		"Everall",
		"Eccleshaw",
		"Fenwick",
		"Frobisher",
		"Garside",
		"Gathercole",
		"Hepworth",
		"Holroyd",
		"Inman",
		"Ibbotson",
		"Jessop",
		"Jolliffe",
		"Kettley",
		"Kirkbride",
		"Lomax",
		"Lazenby",
		"Mabbott",
		"Murgatroyd",
		"Nuttall",
		"Netherwood",
		"Oakden",
		"Oldroyd",
		"Pomfret",
		"Postlethwaite",
		"Quigg",
		"Quartermain",
		"Rushworth",
		"Ramsbottom",
		"Sowerby",
		"Stallard",
		"Tattersall",
		"Thistlewood",
		"Umpleby",
		"Uttley",
		"Varley",
		"Veitch",
		"Wainman",
		"Wigglesworth",
		"Yardley",
		"Yeadon"
	];
	/** How good a club's players usually are in their best years. The top clubs stand out. */
	function usualPeak(club) {
		const { strength } = clubs[club];
		return tuning.peakAtWeakest + strength * tuning.peakPerStrength + Math.max(0, strength - tuning.ordinaryClub) ** 2 * tuning.peakCurve;
	}
	var abilityAt = (peak, age) => Math.min(tuning.maxSkill, Math.max(1, peak - Math.max(0, tuning.peakFrom - age) * tuning.abilityPerYear - Math.max(0, age - tuning.declineFrom) * tuning.declinePerYear));
	/** Someone new, with a name nobody else at the club has. */
	function recruit(club, role, age, taken, seed) {
		const roll = dice(seed);
		let name = "";
		do
			name = `${firstNames[Math.floor(roll() * firstNames.length)]} ${lastNames[Math.floor(roll() * lastNames.length)]}`;
		while (taken.includes(name));
		const peak = usualPeak(club) + (roll() + roll() - 1) * tuning.peakSpread;
		return {
			name,
			role,
			age,
			peak,
			ability: abilityAt(peak, age),
			form: tuning.startForm,
			trust: tuning.startRival.trust,
			out: 0,
			starts: 0,
			matches: 0,
			goals: 0,
			ratings: 0,
			last: null
		};
	}
	/** A full squad, from 16-year-olds to veterans. */
	function newSquad(club, seed, { places } = usualSetup) {
		const roll = dice(seed + club * 86028121);
		const squad = [];
		for (const role of roles) {
			const count = places[role];
			for (let i = 0; i < count; i++) {
				const age = 16 + Math.floor((i + roll()) / count * (tuning.retireAt - 15));
				squad.push(recruit(club, role, age, squad.map((c) => c.name), Math.floor(roll() * 2 ** 31)));
			}
		}
		return squad;
	}
	var scoringShare = {
		goalkeeper: 0,
		defender: 1,
		midfielder: 3,
		striker: 6
	};
	/** A week for a club's computer players. `started` are the ones picked, and `goals` are the ones no real player scored. */
	function playSquad(squad, started, goals, formation, roll) {
		const bench = squad.filter((c) => !started.has(c) && c.out === 0 && c.role !== "goalkeeper");
		const subs = /* @__PURE__ */ new Set();
		while (subs.size < Math.min(tuning.computerSubs, bench.length)) subs.add(bench[Math.floor(roll() * bench.length)]);
		const scorers = /* @__PURE__ */ new Map();
		const best = squad.filter((c) => c.role === "striker").reduce((a, b) => a && a.ability >= b.ability ? a : b, void 0);
		const share = (c) => scoringShare[c.role] * (started.has(c) ? 1 : .25) * (c === best ? tuning.mainScorer : 1);
		const playing = squad.filter((c) => started.has(c) || subs.has(c));
		const shares = playing.reduce((sum, c) => sum + share(c), 0);
		for (let i = 0; shares > 0 && i < goals; i++) {
			var _playing$find, _scorers$get;
			let left = roll() * shares;
			const scorer = (_playing$find = playing.find((c) => (left -= share(c)) < 0)) !== null && _playing$find !== void 0 ? _playing$find : playing[playing.length - 1];
			scorers.set(scorer, ((_scorers$get = scorers.get(scorer)) !== null && _scorers$get !== void 0 ? _scorers$get : 0) + 1);
		}
		const fit = new Map(roles.map((role) => [role, squad.filter((c) => c.role === role && c.out <= 1).length]));
		return squad.map((c) => {
			var _scorers$get2;
			const hurt = roll() < tuning.rivalOutChance;
			const weeks = tuning.rivalOutFewestWeeks + Math.floor(roll() * (tuning.rivalOutMostWeeks - tuning.rivalOutFewestWeeks + 1));
			const swing = roll() + roll() - 1;
			let out = Math.max(0, c.out - 1);
			if (c.out === 0 && hurt && fit.get(c.role) > startersFor(c.role, formation)) {
				fit.set(c.role, fit.get(c.role) - 1);
				out = weeks;
			}
			if (c.out > 0 && !started.has(c)) return _objectSpread2(_objectSpread2({}, c), {}, {
				out,
				last: {
					did: "injured",
					rating: 0
				}
			});
			const trust = c.trust + ((started.has(c) ? tuning.starterTrust : tuning.startRival.trust) - c.trust) * tuning.computerTrustDrift;
			if (!playing.includes(c)) return _objectSpread2(_objectSpread2({}, c), {}, {
				out,
				trust,
				last: {
					did: "bench",
					rating: 0
				}
			});
			const scored = (_scorers$get2 = scorers.get(c)) !== null && _scorers$get2 !== void 0 ? _scorers$get2 : 0;
			const starts = started.has(c);
			const usual = tuning.baseRating + (c.ability - tuning.averageSkill) * tuning.ratingPerSkill;
			const rating = Math.min(10, Math.max(1, usual + swing * (starts ? tuning.rivalSwing : tuning.rivalSubSwing) + scored * tuning.ratingPerGoal));
			return _objectSpread2(_objectSpread2({}, c), {}, {
				out,
				trust,
				last: {
					did: starts ? "started" : "sub",
					rating
				},
				form: c.form + (rating - c.form) * tuning.formFromLastMatch,
				starts: c.starts + Number(starts),
				matches: c.matches + 1,
				goals: c.goals + scored,
				ratings: c.ratings + rating
			});
		});
	}
	/** A summer: everyone is a year older, and the oldest retire. The academy fills the gaps they leave. */
	var ageSquad = (squad) => squad.filter((c) => c.age < tuning.retireAt).map((c) => _objectSpread2(_objectSpread2({}, c), {}, {
		age: c.age + 1,
		ability: abilityAt(c.peak, c.age + 1),
		out: 0,
		starts: 0,
		matches: 0,
		goals: 0,
		ratings: 0,
		totals: void 0
	}));
	/** Computer clubs trade. A club whose team has slipped below its usual level buys from a weaker one, and a squad player goes the other way. */
	function trade(squads, formationOf, seed) {
		const roll = dice(seed);
		const next = squads.map((s) => [...s]);
		const moves = [];
		const moved = /* @__PURE__ */ new Set();
		const buyers = next.map((_, club) => club).sort((a, b) => clubs[b].strength - clubs[a].strength || a - b);
		for (const club of buyers) for (const role of roles) {
			const wish = roll();
			const mine = next[club].filter((c) => c.role === role).sort((a, b) => b.ability - a.ability);
			const first = mine.slice(0, startersFor(role, formationOf(club)));
			const spare = mine.find((c) => !first.includes(c) && c.age > 20 && !moved.has(c));
			const usual = usualPeak(club);
			if (!spare || wish > tuning.tradeChance) continue;
			const weakest = first[first.length - 1];
			if (weakest.ability >= usual) continue;
			const wanted = next.flatMap((squad, from) => clubs[from].strength >= clubs[club].strength ? [] : squad.filter((c) => c.role === role && c.age < tuning.declineFrom && !moved.has(c) && c.ability > weakest.ability + .3 && c.ability < usual + 1 && !next[club].some((m) => m.name === c.name) && !squad.some((m) => m.name === spare.name)).map((c) => ({
				c,
				from
			})));
			if (wanted.length === 0) continue;
			const { c, from } = wanted[Math.floor(roll() * wanted.length)];
			next[club] = next[club].map((m) => m === spare ? c : m);
			next[from] = next[from].map((m) => m === c ? spare : m);
			moved.add(c).add(spare);
			moves.push({
				name: c.name,
				from,
				to: club,
				loan: false
			}, {
				name: spare.name,
				from: club,
				to: from,
				loan: false
			});
		}
		return {
			squads: next,
			moves
		};
	}
	// src/sim/honours.ts
	var awards = [
		"player",
		"young",
		"scorer",
		"assists",
		"keeper"
	];
	var awardNames = {
		player: "Player of the Season",
		young: "Young Player of the Season",
		scorer: "Top Scorer",
		assists: "Most Assists",
		keeper: "Goalkeeper of the Season",
		team: "Team of the Season"
	};
	var noHistory = {
		seasons: [],
		records: {},
		fame: []
	};
	/** Only the season's numbers count, and real and computer players are picked the same way. */
	function divisionHonours(here, champions) {
		const winner = ({ id, name, club }, value) => ({
			id,
			name,
			club,
			value
		});
		const regulars = here.filter((p) => p.matches * 2 >= weeksPerSeason).sort((a, b) => b.average - a.average || b.matches - a.matches || a.club - b.club || (a.name < b.name ? -1 : 1));
		const first = (who) => regulars.filter(who).slice(0, 1).map((p) => winner(p, p.average));
		const most = (of) => {
			const top = Math.max(0, ...here.map(of));
			return top === 0 ? [] : here.filter((p) => of(p) === top).map((p) => winner(p, top));
		};
		return {
			champions,
			awards: {
				player: first(() => true),
				young: first((p) => p.age <= tuning.youngUntil),
				keeper: first((p) => p.role === "goalkeeper"),
				scorer: most((p) => p.goals),
				assists: most((p) => {
					var _p$totals$assists, _p$totals;
					return (_p$totals$assists = (_p$totals = p.totals) === null || _p$totals === void 0 ? void 0 : _p$totals.assists) !== null && _p$totals$assists !== void 0 ? _p$totals$assists : 0;
				})
			},
			team: roles.flatMap((role) => regulars.filter((p) => p.role === role).slice(0, startersFor(role)).map((p) => _objectSpread2(_objectSpread2({}, winner(p, p.average)), {}, { role })))
		};
	}
	/** Everything a real player has won, newest last. */
	var wonBy = ({ seasons }, id) => seasons.flatMap(({ season, divisions }) => divisions.flatMap((d, division) => [...awards.filter((a) => d.awards[a].some((w) => w.id === id)).map((what) => ({
		season,
		division,
		what
	})), ...d.team.some((w) => w.id === id) ? [{
		season,
		division,
		what: "team"
	}] : []]));
	var famous = 20;
	/** Adds the season that has just finished, before anyone gets a year older. */
	function addSeason(history, season, tables, entrants, careers) {
		const seasons = [...history.seasons, {
			season,
			divisions: tables.map((rows, division) => divisionHonours(entrants.filter((p) => p.division === division), standings(rows)[0].club))
		}];
		const records = _objectSpread2({}, history.records);
		const beat = (kind, { id, name, club }, value) => {
			var _old$value;
			const old = records[kind];
			if (value > ((_old$value = old === null || old === void 0 ? void 0 : old.value) !== null && _old$value !== void 0 ? _old$value : 0)) records[kind] = {
				id,
				name,
				club,
				value,
				season
			};
		};
		for (const p of entrants) {
			var _p$totals$assists2, _p$totals2;
			beat("goals", p, p.goals);
			beat("assists", p, (_p$totals$assists2 = (_p$totals2 = p.totals) === null || _p$totals2 === void 0 ? void 0 : _p$totals2.assists) !== null && _p$totals$assists2 !== void 0 ? _p$totals$assists2 : 0);
			if (p.matches * 2 >= weeksPerSeason) beat("rating", p, p.average);
		}
		const fame = [];
		careers.forEach((c, id) => {
			const sum = (of) => c.history.reduce((total, h) => {
				var _h$of;
				return total + ((_h$of = h[of]) !== null && _h$of !== void 0 ? _h$of : 0);
			}, 0);
			const [matches, goals] = [sum("matches"), sum("goals")];
			beat("careerGoals", {
				id,
				name: c.name,
				club: c.club
			}, goals);
			beat("careerMatches", {
				id,
				name: c.name,
				club: c.club
			}, matches);
			if (!careerOver(c)) return;
			const honours = c.history.filter((h) => {
				var _h$finished;
				return ((_h$finished = h.finished) === null || _h$finished === void 0 ? void 0 : _h$finished.division) === 0 && h.finished.place === 1;
			}).length + wonBy(_objectSpread2(_objectSpread2({}, history), {}, { seasons }), id).length;
			if (honours > 0) fame.push({
				id,
				name: c.name,
				club: c.club,
				matches,
				goals,
				average: sum("ratings") / matches,
				honours
			});
		});
		return {
			seasons,
			records,
			fame: fame.sort((a, b) => b.honours - a.honours || b.average - a.average || a.id - b.id).slice(0, famous)
		};
	}
	// src/sim/news.ts
	var hatTrick = 3;
	var named = ({ id, name }) => id === null || id === void 0 ? name : `${name} (real)`;
	function add(all, club, { season, week }, text, big = false, about = null) {
		var _all$club;
		all[club] = [...(_all$club = all[club]) !== null && _all$club !== void 0 ? _all$club : [], {
			season,
			week,
			text,
			big,
			about
		}].slice(-15);
	}
	/** Every club's result, with who scored. */
	function matchNews(news, lineups) {
		const all = _objectSpread2({}, news);
		for (const match of lineups) for (const side of [0, 1]) {
			const [club, other] = side === 0 ? [match.home, match.away] : [match.away, match.home];
			const [ours, theirs] = side === 0 ? [match.us, match.them] : [match.them, match.us];
			const scorers = match.sides[side].filter((r) => r.goals > 0);
			add(all, club, match, `${ours > theirs ? "Won" : ours < theirs ? "Lost" : "Drew"} ${ours}-${theirs} ${side === 0 ? "at home to" : "away at"} ${clubs[other].name}.` + (scorers.length > 0 ? ` Scored: ${scorers.map((r) => named(r) + (r.goals > 1 ? ` ${r.goals}` : "")).join(", ")}.` : ""));
			for (const r of scorers) if (r.goals >= hatTrick) add(all, club, match, `${named(r)} scored ${r.goals} goals against ${clubs[other].name}!`, true, r.id);
		}
		return all;
	}
	/** Where every club finished, and who went up or down. `when` is the last week of the season. */
	function seasonNews(news, ended, next, when) {
		const all = _objectSpread2({}, news);
		ended.forEach((rows, division) => standings(rows).forEach(({ club }, i) => {
			add(all, club, when, `Finished ${ordinal(i + 1)} in Division ${division + 1}.`);
			const now = myDivision(next, club);
			if (now !== division) add(all, club, when, `${now < division ? "Promoted" : "Relegated"} to Division ${now + 1}.`, true);
		}));
		return all;
	}
	/** Who won what at each club. */
	function awardNews(news, { season, divisions }) {
		const all = _objectSpread2({}, news);
		divisions.forEach((d, i) => awards.forEach((a) => d.awards[a].forEach((w) => {
			add(all, w.club, {
				season,
				week: weeksPerSeason
			}, `Award: ${named(w)} won ${awardNames[a]} in Division ${i + 1}.`, w.id !== null, w.id);
		})));
		return all;
	}
	/** Everyone who has just come or gone. Real players get a line each, and computer players share one. */
	function moveNews(news, moves, when) {
		const all = _objectSpread2({}, news);
		const groups = /* @__PURE__ */ new Map();
		const tell = (club, m, what, say) => {
			var _groups$get;
			if (m.id !== void 0) return add(all, club, when, say(named(m)), true, m.id);
			const key = `${club} ${what}`;
			const group = (_groups$get = groups.get(key)) !== null && _groups$get !== void 0 ? _groups$get : {
				club,
				names: [],
				say
			};
			group.names.push(m.name);
			groups.set(key, group);
		};
		for (const m of moves) {
			if (typeof m.to === "number") {
				const how = m.back ? "Back from loan" : m.from === "academy" ? "Joined from the academy" : m.loan ? "Joined on loan" : "Signed";
				tell(m.to, m, how, (names) => `${how}: ${names}${m.id !== void 0 && m.from !== "academy" ? `, from ${clubs[m.from].name}` : ""}.`);
			}
			if (typeof m.from === "number") {
				const how = m.back ? "Loan over" : m.to === "retired" ? "Retired" : m.to === "released" ? "Released" : m.loan ? "Left on loan" : "Sold";
				tell(m.from, m, how, (names) => `${how}: ${names}${m.id !== void 0 && typeof m.to === "number" ? `, to ${clubs[m.to].name}` : ""}.`);
			}
		}
		for (const { club, names, say } of groups.values()) add(all, club, when, say(names.join(", ")));
		return all;
	}
	/** The match a real player was in last. */
	var matchOf = (lineups, id) => {
		var _lineups$find;
		return (_lineups$find = lineups.find((l) => l.sides.some((side) => side.some((r) => r.id === id)))) !== null && _lineups$find !== void 0 ? _lineups$find : null;
	};
	/** The best-rated real players of the week, from the whole world. */
	var bestReal = (lineups, count = 10) => lineups.flatMap((l) => l.sides.flatMap((side, i) => side.filter((r) => r.id !== null).map((r) => _objectSpread2(_objectSpread2({}, r), {}, { club: i === 0 ? l.home : l.away })))).sort((a, b) => b.rating - a.rating || b.goals - a.goals).slice(0, count);
	// src/sim/players.ts
	var _excluded$1 = [
		"id",
		"name",
		"club",
		"matches"
	], _excluded2 = ["matches"];
	var addTotals = (so, { stats: s }) => {
		var _so$assists, _so$shots, _so$passes, _so$passed, _so$tackles;
		return s && {
			assists: ((_so$assists = so === null || so === void 0 ? void 0 : so.assists) !== null && _so$assists !== void 0 ? _so$assists : 0) + s.assists,
			shots: ((_so$shots = so === null || so === void 0 ? void 0 : so.shots) !== null && _so$shots !== void 0 ? _so$shots : 0) + s.shots,
			passes: ((_so$passes = so === null || so === void 0 ? void 0 : so.passes) !== null && _so$passes !== void 0 ? _so$passes : 0) + s.passes,
			passed: ((_so$passed = so === null || so === void 0 ? void 0 : so.passed) !== null && _so$passed !== void 0 ? _so$passed : 0) + s.passed,
			tackles: ((_so$tackles = so === null || so === void 0 ? void 0 : so.tackles) !== null && _so$tackles !== void 0 ? _so$tackles : 0) + s.tackles
		};
	};
	var line = ({ matches, starts, goals = 0, ratings, totals }) => ({
		matches,
		starts,
		goals,
		average: matches > 0 ? ratings / matches : null,
		totals: totals !== null && totals !== void 0 ? totals : null
	});
	function realPage(id, career, honours = []) {
		var _parent$club;
		const { name, position, club, history, parent, best } = career;
		return {
			id,
			name,
			role: position,
			club,
			age: age(career),
			ability: ability(career),
			retired: careerOver(career),
			onLoanFrom: (_parent$club = parent === null || parent === void 0 ? void 0 : parent.club) !== null && _parent$club !== void 0 ? _parent$club : null,
			season: line(history[history.length - 1]),
			honours,
			past: history.map((h) => _objectSpread2({
				season: h.season,
				clubs: h.clubs,
				choice: h.choice,
				finished: h.finished
			}, line(h))),
			best: best && {
				season: best.season,
				club: best.club,
				opponent: best.match.opponent,
				home: best.match.home,
				goalsFor: best.match.goalsFor,
				goalsAgainst: best.match.goalsAgainst,
				rating: best.match.rating
			}
		};
	}
	var computerPage = (club, c) => ({
		id: null,
		name: c.name,
		role: c.role,
		club,
		age: c.age,
		ability: c.ability,
		retired: false,
		onLoanFrom: null,
		season: line(c),
		past: [],
		honours: [],
		best: null
	});
	var boards = [
		"goals",
		"assists",
		"rating",
		"tackles"
	];
	var shown = 10;
	/** `playing` is everyone with a place at a club, real or not. */
	function leadersOf(playing, divisions, when) {
		const places = {};
		const value = {
			goals: (p) => p.goals,
			assists: (p) => {
				var _p$totals$assists, _p$totals;
				return (_p$totals$assists = (_p$totals = p.totals) === null || _p$totals === void 0 ? void 0 : _p$totals.assists) !== null && _p$totals$assists !== void 0 ? _p$totals$assists : 0;
			},
			tackles: (p) => {
				var _p$totals$tackles, _p$totals2;
				return (_p$totals$tackles = (_p$totals2 = p.totals) === null || _p$totals2 === void 0 ? void 0 : _p$totals2.tackles) !== null && _p$totals$tackles !== void 0 ? _p$totals$tackles : 0;
			},
			rating: (p) => {
				var _p$average;
				return p.matches * 2 >= when.week ? (_p$average = p.average) !== null && _p$average !== void 0 ? _p$average : 0 : 0;
			}
		};
		const lists = Array.from({ length: divisions }, (_, division) => {
			const here = playing.filter((p) => p.division === division);
			return Object.fromEntries(boards.map((board) => {
				const ranked = here.map((_ref) => {
					let { id, name, club, matches } = _ref, p = _objectWithoutProperties(_ref, _excluded$1);
					return {
						id,
						name,
						club,
						matches,
						value: value[board](_objectSpread2({ matches }, p)),
						place: 0
					};
				}).filter((p) => p.value > 0).sort((a, b) => b.value - a.value || a.matches - b.matches || a.club - b.club || (a.name < b.name ? -1 : 1)).map((_ref2) => {
					let { matches } = _ref2;
					return _objectWithoutProperties(_ref2, _excluded2);
				});
				ranked.forEach((p, i) => {
					var _p$id, _places$_p$id;
					p.place = i > 0 && ranked[i - 1].value === p.value ? ranked[i - 1].place : i + 1;
					if (p.id !== null) ((_places$_p$id = places[_p$id = p.id]) !== null && _places$_p$id !== void 0 ? _places$_p$id : places[_p$id] = {})[board] = p;
				});
				return [board, ranked.slice(0, shown)];
			}));
		});
		return _objectSpread2(_objectSpread2({}, when), {}, {
			divisions: lists,
			places
		});
	}
	/** One of last week's matches, by its home club. */
	var matchAt = (lineups, home) => {
		var _lineups$find;
		return (_lineups$find = lineups.find((l) => l.home === home)) !== null && _lineups$find !== void 0 ? _lineups$find : null;
	};
	// src/sim/stats.ts
	var toldIn = ({ moments }) => ({
		missed: moments.filter((m) => m.did === "shot").length,
		tackles: moments.filter((m) => m.did === "tackle").length,
		assists: moments.filter((m) => m.did === "assist").length
	});
	/** The same line-ups with numbers that add up to the score. `gap` is how much stronger the home side is. */
	function withStats(match, gap, told, seed) {
		const roll = dice(seed);
		const swing = (most) => (roll() + roll() - 1) * most;
		const count = (average) => {
			const stop = Math.exp(-average);
			let n = 0;
			for (let p = roll(); p > stop; p *= roll()) n++;
			return n;
		};
		const s = tuning.stats;
		const home = Math.round(Math.min(s.mostPossession, Math.max(100 - s.mostPossession, 50 + gap * s.possessionPerStrength + s.possessionAtHome + swing(s.possessionSwing))));
		const sides = match.sides.map((rows, i) => {
			const [ball, edge] = i === 0 ? [home / 50, gap] : [2 - home / 50, -gap];
			const attack = Math.exp(edge * s.shotsPerStrength + (i === 0 ? tuning.homeBoost : -tuning.homeBoost) + swing(s.attackSwing));
			return rows.map((r) => {
				var _told$get, _r$id, _told$get$assists, _told$get2, _r$id2;
				const usual = s.each[r.role];
				const time = r.started ? 1 : (90 - tuning.subMinute) / 90;
				const { missed, tackles } = (_told$get = told.get((_r$id = r.id) !== null && _r$id !== void 0 ? _r$id : -1)) !== null && _told$get !== void 0 ? _told$get : {
					missed: 0,
					tackles: 0
				};
				const saved = count(usual.saved * time * attack);
				const wide = Math.max(missed, count(usual.wide * time * attack));
				const good = r.rating - tuning.baseRating;
				const passes = Math.max(1, Math.round(usual.passes * time * ball * (1 + swing(s.passSwing))));
				const passed = Math.round(passes * Math.min(.97, Math.max(.3, usual.accuracy + good * s.accuracyPerRating + swing(s.accuracySwing))));
				return _objectSpread2(_objectSpread2({}, r), {}, { stats: {
					shots: r.goals + saved + wide,
					onTarget: r.goals + saved,
					passes,
					passed,
					saves: 0,
					assists: (_told$get$assists = (_told$get2 = told.get((_r$id2 = r.id) !== null && _r$id2 !== void 0 ? _r$id2 : -1)) === null || _told$get2 === void 0 ? void 0 : _told$get2.assists) !== null && _told$get$assists !== void 0 ? _told$get$assists : 0,
					tackles: Math.max(tackles, count(usual.tackles * time * (2 - ball)))
				} });
			});
		});
		const teams = sides.map((rows, i) => {
			const sum = (of) => rows.reduce((total, r) => total + r.stats[of], 0);
			const ball = (i === 0 ? home / 50 : 2 - home / 50) * Math.exp(i === 0 ? tuning.homeBoost : -tuning.homeBoost);
			return {
				possession: i === 0 ? home : 100 - home,
				shots: sum("shots"),
				onTarget: sum("onTarget"),
				corners: count(s.corners * ball * (1 + swing(s.cornerSwing))),
				fouls: count(s.fouls)
			};
		});
		sides.forEach((rows, i) => {
			const keeper = rows.find((r) => r.role === "goalkeeper");
			if (keeper) keeper.stats.saves = teams[1 - i].onTarget - (i === 0 ? match.them : match.us);
		});
		for (const rows of sides) {
			let given = rows.reduce((sum, r) => sum + r.stats.assists, 0);
			for (const scorer of rows) for (let goal = 0; goal < scorer.goals; goal++) {
				if (given > 0 && scorer.id === null) {
					given--;
					continue;
				}
				if (roll() >= s.assisted) continue;
				const others = rows.filter((r) => r.id === null && r !== scorer);
				const share = (r) => s.assistShare[r.role] * (r.started ? 1 : (90 - tuning.subMinute) / 90);
				let left = roll() * others.reduce((sum, r) => sum + share(r), 0);
				const maker = others.find((r) => (left -= share(r)) < 0);
				if (maker) maker.stats.assists++;
			}
		}
		return _objectSpread2(_objectSpread2({}, match), {}, {
			sides,
			teams
		});
	}
	// src/sim/world.ts
	function newWorld(seed) {
		const tables = firstTables(seed);
		const setups = tables.flat().map((_, club) => newSetup(club, seed));
		return {
			seed,
			season: 1,
			week: 1,
			tables,
			setups,
			squads: setups.map((setup, club) => newSquad(club, seed, setup)),
			moves: [],
			members: [],
			lineups: [],
			news: {}
		};
	}
	var setupOf = (world, club) => {
		var _world$setups$club, _world$setups;
		return (_world$setups$club = (_world$setups = world.setups) === null || _world$setups === void 0 ? void 0 : _world$setups[club]) !== null && _world$setups$club !== void 0 ? _world$setups$club : usualSetup;
	};
	var startersAt = (world, club, role) => startersFor(role, setupOf(world, club).formation);
	/** Players whose careers are still going. */
	var active = (world) => world.members.flatMap((member, id) => careerOver(member.career) ? [] : [_objectSpread2({ id }, member)]);
	var keyOf = (club, position) => `${club} ${position}`;
	/** How many real players count towards each club and position. Someone out on loan keeps their place at home. */
	function headcount(world) {
		const count = /* @__PURE__ */ new Map();
		for (const { career: { club, parent, position } } of active(world)) {
			var _count$get;
			for (const at of parent ? [club, parent.club] : [club]) count.set(keyOf(at, position), ((_count$get = count.get(keyOf(at, position))) !== null && _count$get !== void 0 ? _count$get : 0) + 1);
		}
		return count;
	}
	var hasRoom = (world, count, club, position) => {
		var _count$get2;
		return ((_count$get2 = count.get(keyOf(club, position))) !== null && _count$get2 !== void 0 ? _count$get2 : 0) < setupOf(world, club).places[position];
	};
	var isFull = (world, club, position) => !hasRoom(world, headcount(world), club, position);
	/** Keeps a squad the right size: computer players make way for real ones, weakest first, and the academy brings through a 16-year-old for every gap real players don't fill. */
	function fillSquad(world, club) {
		let squad = world.squads[club];
		const moves = [];
		const here = active(world).filter(({ career }) => career.club === club);
		for (const role of roles) {
			const computers = squad.filter((c) => c.role === role).sort((a, b) => b.ability - a.ability);
			const want = Math.max(0, setupOf(world, club).places[role] - here.filter(({ career }) => career.position === role).length);
			const gone = new Set(computers.slice(want));
			for (const { name } of gone) moves.push({
				name,
				from: club,
				to: "released"
			});
			squad = squad.filter((c) => !gone.has(c));
			for (let n = computers.length; n < want; n++) {
				const number = world.seed + world.season * 7907 + world.week * 613 + club * 104729 + squad.length * 31 + world.members.length;
				const youngster = recruit(club, role, 16, squad.map((c) => c.name), number);
				squad = [...squad, youngster];
				moves.push({
					name: youngster.name,
					from: "academy",
					to: club
				});
			}
		}
		return _objectSpread2(_objectSpread2({}, world), {}, {
			moves: [...world.moves, ...moves],
			squads: world.squads.map((s, n) => n === club ? squad : s)
		});
	}
	/** A real player as the rest of the squad sees them. Before kick-off that leaves out what they've planned. */
	function asRival(id, career, kickOff) {
		return {
			name: career.name,
			ability: ability(career),
			form: career.form,
			trust: kickOff ? trustAtSelection(career) : career.trust,
			person: {
				id,
				tiredness: kickOff ? tirednessAtKickOff(career) : career.tiredness,
				knock: kickOff ? knockAtKickOff(career) : career.situation.knock
			}
		};
	}
	/** Everyone at each club for each position, best first and the injured last. `luck` is the manager's mood on the day. */
	function rank(world, kickOff = false, luck = () => 0) {
		const all = /* @__PURE__ */ new Map();
		const add = (key, rival, out, computer) => {
			const option = {
				rival,
				out,
				score: standing(rival) + luck(),
				computer
			};
			const list = all.get(key);
			if (list) list.push(option);
			else all.set(key, [option]);
		};
		world.squads.forEach((squad, club) => squad.forEach((c) => add(keyOf(club, c.role), {
			name: c.name,
			ability: c.ability,
			form: c.form,
			trust: Math.round(c.trust)
		}, c.out, c)));
		for (const { id, career } of active(world)) add(keyOf(career.club, career.position), asRival(id, career, kickOff), 0, null);
		for (const list of all.values()) list.sort((a, b) => Number(a.out > 0) - Number(b.out > 0) || b.score - a.score);
		return all;
	}
	/** The player you have to beat to start: the last of the others who would make the team. */
	function toBeat(options, start, id) {
		const others = options.filter((o) => {
			var _o$rival$person;
			return ((_o$rival$person = o.rival.person) === null || _o$rival$person === void 0 ? void 0 : _o$rival$person.id) !== id;
		});
		return others[Math.min(others.length, start) - 1];
	}
	var against = (career, { rival, out }) => _objectSpread2(_objectSpread2({}, career), {}, {
		rival,
		situation: _objectSpread2(_objectSpread2({}, career.situation), {}, { rivalOut: out })
	});
	/** Shows everyone who they have to beat. */
	function seeRivals(world) {
		const all = rank(world);
		return _objectSpread2(_objectSpread2({}, world), {}, { members: world.members.map((m, id) => careerOver(m.career) ? m : _objectSpread2(_objectSpread2({}, m), {}, { career: against(m.career, toBeat(all.get(keyOf(m.career.club, m.career.position)), startersAt(world, m.career.club, m.career.position), id)) })) });
	}
	/** Where a player would stand at a club, if they were there now. */
	function chanceAt(world, all, career, club, id) {
		const here = all.get(keyOf(club, career.position));
		const others = here.filter((o) => {
			var _o$rival$person2;
			return ((_o$rival$person2 = o.rival.person) === null || _o$rival$person2 === void 0 ? void 0 : _o$rival$person2.id) !== id;
		});
		const you = asRival(id, club === career.club ? career : _objectSpread2(_objectSpread2({}, career), {}, { trust: tuning.moveTrust }), false);
		const { formation, places } = setupOf(world, club);
		const start = startersFor(career.position, formation);
		const of = Math.min(others.length + 1, places[career.position]);
		return {
			rank: Math.min(of, 1 + others.filter((o) => o.out === 0 && o.score > standing(you)).length),
			of,
			start,
			formation,
			rival: toBeat(here, start, id).rival
		};
	}
	/** Everyone asks about the same world between changes, so it is only ranked once. */
	var ranks = /* @__PURE__ */ new WeakMap();
	function rankNow(world) {
		var _ranks$get;
		const all = (_ranks$get = ranks.get(world)) !== null && _ranks$get !== void 0 ? _ranks$get : rank(world);
		ranks.set(world, all);
		return all;
	}
	var yourChance = (world, id) => chanceAt(world, rankNow(world), world.members[id].career, world.members[id].career.club, id);
	/** Every career shares the world's tables. */
	var setTables = (world, tables) => _objectSpread2(_objectSpread2({}, world), {}, {
		tables,
		members: world.members.map((m) => _objectSpread2(_objectSpread2({}, m), {}, { career: _objectSpread2(_objectSpread2({}, m.career), {}, { tables }) }))
	});
	var smallest = (academy) => academy === "small" ? 1 : tuning.academyStrength[academy][0];
	var clubsFor = (world, academy) => world.tables.flat().map((r) => r.club).filter((id) => clubs[id].strength >= smallest(academy) && clubs[id].strength <= tuning.academyStrength[academy][1]);
	/** Adds divisions until someone in any position could still join a small club. */
	function makeRoom(world) {
		const count = headcount(world);
		while (positions.some((position) => !clubsFor(world, "small").some((club) => hasRoom(world, count, club, position)))) {
			const rows = newDivision(world.tables, world.week, world.seed + world.tables.length * 0xec51ed);
			if (!rows) return world;
			const added = rows.map((_, i) => world.squads.length + i);
			const setups = world.setups && [...world.setups, ...added.map((club) => newSetup(club, world.seed))];
			world = setTables(_objectSpread2(_objectSpread2({}, world), {}, {
				setups,
				squads: [...world.squads, ...added.map((club) => newSquad(club, world.seed, setups === null || setups === void 0 ? void 0 : setups[club]))]
			}), [...world.tables, rows]);
		}
		return world;
	}
	/** One offer from each kind of club with room. They fill a club up with a few real players before opening another. */
	function joinOffers(world, seed, position) {
		var _real$get;
		const roll = dice(seed);
		const room = headcount(world);
		const all = rankNow(world);
		const real = /* @__PURE__ */ new Map();
		for (const { career } of active(world)) real.set(career.club, ((_real$get = real.get(career.club)) !== null && _real$get !== void 0 ? _real$get : 0) + 1);
		return academies.flatMap((academy) => {
			const luck = roll();
			const open = clubsFor(world, academy).filter((club) => hasRoom(world, room, club, position)).sort((a, b) => a - b);
			const has = (club) => {
				var _real$get2;
				return (_real$get2 = real.get(club)) !== null && _real$get2 !== void 0 ? _real$get2 : 0;
			};
			const started = open.filter((club) => has(club) > 0 && has(club) < tuning.enoughTeammates);
			const untouched = open.filter((club) => has(club) === 0);
			const fits = started.length > 0 ? started : untouched.length > 0 ? untouched : open;
			if (fits.length === 0) return [];
			const club = fits[Math.floor(luck * fits.length)];
			const fresh = newCareer(seed, {
				name: "",
				position,
				strongest: null,
				club
			});
			return [{
				academy,
				club,
				teammates: has(club),
				chance: chanceAt(world, all, fresh, club, -1)
			}];
		});
	}
	/** A new player signs for a club, at any point in the season. Their number is the last one in the list. */
	function join(world, seed, you, pretend = false) {
		if (!hasRoom(world, headcount(world), you.club, you.position)) throw new Error(`No room at ${clubs[you.club].name}`);
		const career = _objectSpread2(_objectSpread2({}, newCareer(seed, you)), {}, {
			week: world.week,
			tables: world.tables,
			split: tuning.firstPlan,
			seasons: tuning.worldSeasons
		});
		return tellMoves(world, seeRivals(makeRoom(fillSquad(_objectSpread2(_objectSpread2({}, world), {}, {
			moves: [...world.moves, {
				id: world.members.length,
				name: career.name,
				from: "academy",
				to: career.club
			}],
			members: [...world.members, {
				career,
				plan: tuning.firstPlan,
				pretend
			}]
		}), you.club))));
	}
	/** Puts everyone who has come or gone since `before` in their clubs' news. */
	function tellMoves(before, after) {
		const old = new Set(before.moves);
		return _objectSpread2(_objectSpread2({}, after), {}, { news: moveNews(after.news, after.moves.filter((m) => !old.has(m)), after) });
	}
	/** Saves a player's choices for the week. */
	function setCareer(world, id, career) {
		const plan = pointsLeft(career.split) === 0 ? career.split : world.members[id].plan;
		return _objectSpread2(_objectSpread2({}, world), {}, { members: world.members.map((m, n) => n === id ? _objectSpread2(_objectSpread2({}, m), {}, {
			career,
			plan
		}) : m) });
	}
	/** The clubs that want a player now, in the summer or halfway through a season. Nobody offers unless they'd have a use for them. */
	function worldOffers(world, id) {
		var _career$summer;
		const { career } = world.members[id];
		const room = headcount(world);
		const all = rankNow(world);
		const roll = dice(career.seed + career.season * 0xec4ba7 + Number((_career$summer = career.summer) !== null && _career$summer !== void 0 ? _career$summer : false));
		const mine = clubs[career.club].strength;
		const been = career.history.slice(-2).flatMap((h) => h.clubs);
		const open = world.tables.flat().map((r) => r.club).sort((a, b) => a - b).filter((club) => club !== career.club && !been.includes(club) && hasRoom(world, room, club, career.position)).map((club) => ({
			club,
			strength: clubs[club].strength,
			chance: chanceAt(world, all, career, club, id)
		}));
		/** One of the strongest few that fit. */
		const pick = (fits) => {
			const luck = roll();
			const best = [...fits].sort((a, b) => b.strength - a.strength).slice(0, 4);
			return best[Math.floor(luck * best.length)];
		};
		const found = [];
		const add = (move, from, why) => {
			if (from && !found.some((o) => o.club === from.club)) found.push({
				move,
				club: from.club,
				why,
				rival: from.chance.rival,
				chance: from.chance
			});
		};
		const wouldStart = open.filter(({ chance }) => chance.rank <= chance.start);
		if (age(career) <= tuning.loanUntilAge && yourChance(world, id).rank > startersAt(world, career.club, career.position)) add("loan", pick(wouldStart.filter((o) => o.strength < mine)), `They need a ${career.position} ${career.summer ? "for the season" : "until the summer"}.`);
		const { ratings, matches } = career.history[career.history.length - (career.summer ? 2 : 1)];
		const average = matches > 0 ? ratings / matches : 0;
		if (career.scouted > 0 || average >= tuning.wantedRating) add("transfer", pick(open.filter((o) => o.strength > mine && o.strength <= mine + tuning.transferStep + career.scouted && o.chance.rank <= o.chance.start + 1)), career.scouted > 0 ? "Their scout liked what he saw." : `They noticed your average rating of ${average.toFixed(1)} ${career.summer ? "last" : "this"} season.`);
		const level = open.filter((o) => o.strength <= mine);
		const keenest = Math.min(...level.map((o) => o.chance.rank - o.chance.start));
		add("transfer", pick(level.filter((o) => o.chance.rank - o.chance.start <= Math.max(0, keenest))), "They think you could do well with a fresh start.");
		return found;
	}
	/** A move, or null to stay, without working out everyone's rivals again. */
	function settle(world, id, offer) {
		const before = world.members[id].career;
		const next = setCareer(world, id, decide(before, offer));
		if (!offer) return next;
		if (!hasRoom(world, headcount(world), offer.club, before.position)) throw new Error(`No room at ${clubs[offer.club].name}`);
		const moves = [...world.moves, {
			id,
			name: before.name,
			from: before.club,
			to: offer.club,
			loan: offer.move === "loan"
		}];
		return fillSquad(fillSquad(_objectSpread2(_objectSpread2({}, next), {}, { moves }), offer.club), before.club);
	}
	var answer = (world, id, offer) => tellMoves(world, seeRivals(makeRoom(settle(world, id, offer))));
	/** From 31 you can choose to make this season your last, and change your mind until it ends. */
	function retire(world, id, stop) {
		const { career } = world.members[id];
		if (age(career) < tuning.retireFrom) throw new Error(`You can't retire before ${tuning.retireFrom}`);
		return setCareer(world, id, _objectSpread2(_objectSpread2({}, career), {}, { seasons: stop ? career.season : tuning.worldSeasons }));
	}
	/** Plays a week for everyone. After the last one, the next season starts straight away. */
	function playWorldWeek(world) {
		var _next$history;
		const before = world;
		for (const { id, career, pretend } of active(world)) {
			if (pretend && age(career) >= tuning.retireFrom + 2) world = retire(world, id, true);
			if (!windowOpen(career)) continue;
			const choices = pretend ? [null, ...worldOffers(world, id)] : [null];
			world = settle(world, id, choices[Math.floor(dice(weekSeed(career) + 4)() * choices.length)]);
		}
		world = makeRoom(_objectSpread2(_objectSpread2({}, world), {}, { members: world.members.map((m) => {
			if (careerOver(m.career)) return m;
			const split = m.pretend ? planner(m.career) : pointsLeft(m.career.split) === 0 ? m.career.split : m.plan;
			return _objectSpread2(_objectSpread2({}, m), {}, { career: _objectSpread2(_objectSpread2({}, m.career), {}, { split }) });
		}) }));
		const { season, week, seed } = world;
		const weekly = seed + ((season - 1) * weeksPerSeason + week) * 7919;
		const mood = dice(weekly + 3);
		const all = rank(world, true, () => (mood() + mood() - 1) * tuning.pickLuck * Math.SQRT1_2);
		const started = /* @__PURE__ */ new Set();
		const people = /* @__PURE__ */ new Set();
		world.squads.forEach((_, club) => roles.forEach((role) => {
			var _all$get;
			for (const { computer, rival } of ((_all$get = all.get(keyOf(club, role))) !== null && _all$get !== void 0 ? _all$get : []).slice(0, startersAt(world, club, role))) if (computer) started.add(computer);
			else people.add(rival.person.id);
		}));
		const teams = /* @__PURE__ */ new Map();
		for (const { id, career: c } of active(world)) {
			var _teams$get;
			const career = against(c, toBeat(all.get(keyOf(c.club, c.position)), startersAt(world, c.club, c.position), id));
			teams.set(c.club, [...(_teams$get = teams.get(c.club)) !== null && _teams$get !== void 0 ? _teams$get : [], {
				id,
				career,
				ready: beforeMatch(career)
			}]);
		}
		const matches = /* @__PURE__ */ new Map();
		const others = /* @__PURE__ */ new Map();
		const scores = [];
		const roll = dice(weekly + 1);
		const side = (club) => {
			var _teams$get2;
			return {
				club: clubs[club],
				players: ((_teams$get2 = teams.get(club)) !== null && _teams$get2 !== void 0 ? _teams$get2 : []).map(({ id, ready }) => _objectSpread2(_objectSpread2({}, ready.player), {}, { started: people.has(id) }))
			};
		};
		const tables = world.tables.map((rows) => playDivision(rows, week, (home, away) => {
			if (!teams.has(home) && !teams.has(away)) {
				const score = usualScore(home, away, roll);
				others.set(home, score.us).set(away, score.them);
				scores.push(_objectSpread2({
					home,
					away
				}, score));
				return score;
			}
			const result = playTeams(side(home), side(away), weekly + (home + 1) * 1299709);
			const record = (club, goals, theirs) => {
				var _teams$get3;
				(_teams$get3 = teams.get(club)) === null || _teams$get3 === void 0 || _teams$get3.forEach(({ id }, i) => matches.set(id, theirs[i]));
				others.set(club, goals - theirs.reduce((sum, m) => sum + goalsScored(m), 0));
			};
			record(home, result.us, result.home);
			record(away, result.them, result.away);
			scores.push({
				home,
				away,
				us: result.us,
				them: result.them
			});
			return result;
		}));
		const members = [...world.members];
		for (const { id, career, ready } of [...teams.values()].flat()) {
			const next = afterMatch(career, ready, explainPick(career, people.has(id)), matches.get(id), tables, dice(weekSeed(career) + 2));
			members[id] = _objectSpread2(_objectSpread2({}, members[id]), {}, { career: next });
		}
		const squads = world.squads.map((squad, club) => playSquad(squad, started, others.get(club), setupOf(world, club).formation, dice(weekly + 2 + club * 32452843)));
		const played = (club) => {
			var _teams$get4;
			return [...squads[club].flatMap((c, i) => {
				var _c$last, _c$last2;
				return ((_c$last = c.last) === null || _c$last === void 0 ? void 0 : _c$last.did) === "started" || ((_c$last2 = c.last) === null || _c$last2 === void 0 ? void 0 : _c$last2.did) === "sub" ? [{
					id: null,
					name: c.name,
					role: c.role,
					started: c.last.did === "started",
					rating: c.last.rating,
					goals: c.goals - world.squads[club][i].goals
				}] : [];
			}), ...((_teams$get4 = teams.get(club)) !== null && _teams$get4 !== void 0 ? _teams$get4 : []).map(({ id, career }) => {
				const match = matches.get(id);
				return {
					id,
					name: career.name,
					role: career.position,
					started: match.started,
					rating: match.rating,
					goals: goalsScored(match)
				};
			})].sort((a, b) => Number(b.started) - Number(a.started) || roles.indexOf(a.role) - roles.indexOf(b.role));
		};
		const told = new Map([...matches].map(([id, match]) => [id, toldIn(match)]));
		const lineups = scores.map((s) => withStats(_objectSpread2(_objectSpread2({
			season,
			week
		}, s), {}, { sides: [played(s.home), played(s.away)] }), clubs[s.home].strength - clubs[s.away].strength, told, weekly + 4 + (s.home + 1) * 0xec4ba7));
		for (const { home, away, sides } of lineups) sides.forEach((rows, side) => rows.forEach((r) => {
			if (r.id === null) {
				const squad = squads[side === 0 ? home : away];
				const i = squad.findIndex((c) => c.name === r.name);
				squad[i] = _objectSpread2(_objectSpread2({}, squad[i]), {}, { totals: addTotals(squad[i].totals, r) });
			} else {
				const { career } = members[r.id];
				const record = career.history[career.history.length - 1];
				members[r.id] = _objectSpread2(_objectSpread2({}, members[r.id]), {}, { career: _objectSpread2(_objectSpread2({}, career), {}, { history: [...career.history.slice(0, -1), _objectSpread2(_objectSpread2({}, record), {}, { totals: addTotals(record.totals, r) })] }) });
			}
		}));
		let next = setTables(_objectSpread2(_objectSpread2({}, world), {}, {
			week: week + 1,
			members,
			squads,
			lineups,
			news: matchNews(world.news, lineups)
		}), tables);
		const entrants = playedIn(next, season);
		next = _objectSpread2(_objectSpread2({}, next), {}, { leaders: leadersOf(entrants, tables.length, {
			season,
			week
		}) });
		if (week === weeksPerSeason) next = _objectSpread2(_objectSpread2({}, next), {}, { history: addSeason((_next$history = next.history) !== null && _next$history !== void 0 ? _next$history : noHistory, season, tables, entrants, members.map((m) => m.career)) });
		if (week === weeksPerSeason) next = newSeason(next, [...teams.values()].flat().map(({ id }) => id));
		else if (next.week === tuning.windowWeek) next = computersMove(next);
		return tellMoves(before, withAdvice(seeRivals(next)));
	}
	function computersMove(world) {
		const { squads, moves } = trade(world.squads, (club) => setupOf(world, club).formation, world.seed + world.season * 49979687 + world.week);
		return _objectSpread2(_objectSpread2({}, world), {}, {
			squads,
			moves: [...world.moves, ...moves]
		});
	}
	/** What would help next week depends on the rival you'll have then. */
	var withAdvice = (world) => _objectSpread2(_objectSpread2({}, world), {}, { members: world.members.map((m) => {
		const { lastReport } = m.career;
		if (!lastReport || careerOver(m.career)) return m;
		return _objectSpread2(_objectSpread2({}, m), {}, { career: _objectSpread2(_objectSpread2({}, m.career), {}, { lastReport: _objectSpread2(_objectSpread2({}, lastReport), {}, { selection: [lastReport.selection[0], advice(m.career).text] }) }) });
	}) });
	/** Promotion and relegation, everyone gets a year older, loans end, academies fill the gaps, and clubs trade before real players choose. */
	function newSeason(ended, playing) {
		var _ended$setups;
		const season = ended.season + 1;
		const tables = nextTables(ended.tables, ended.seed + season * 104729);
		const retired = (name, from, id) => ({
			name,
			from,
			to: "retired",
			id
		});
		let world = _objectSpread2(_objectSpread2({}, ended), {}, {
			season,
			week: 1,
			tables,
			news: awardNews(seasonNews(ended.news, ended.tables, tables, {
				season: ended.season,
				week: weeksPerSeason
			}), ended.history.seasons[ended.history.seasons.length - 1]),
			moves: [...playing.flatMap((id) => {
				const { career: c } = ended.members[id];
				return careerOver(c) ? [retired(c.name, c.club, id)] : c.parent ? [{
					id,
					name: c.name,
					from: c.club,
					to: c.parent.club,
					back: true
				}] : [];
			}), ...ended.squads.flatMap((squad, club) => squad.filter((c) => c.age >= tuning.retireAt).map((c) => retired(c.name, club)))],
			setups: (_ended$setups = ended.setups) !== null && _ended$setups !== void 0 ? _ended$setups : ended.squads.map((_, club) => newSetup(club, ended.seed)),
			squads: ended.squads.map(ageSquad),
			members: ended.members.map((m) => _objectSpread2(_objectSpread2({}, m), {}, { career: careerOver(m.career) ? _objectSpread2(_objectSpread2({}, m.career), {}, { tables }) : _objectSpread2(_objectSpread2({}, nextSeason(m.career, tables)), {}, {
				lastReport: m.career.lastReport,
				summer: true
			}) }))
		});
		for (let club = 0; club < world.squads.length; club++) world = fillSquad(world, club);
		return makeRoom(computersMove(world));
	}
	/** Everyone at a club this season. Includes real players whose careers end with its last match. */
	function playedIn(world, season) {
		const division = new Map(world.tables.flatMap((rows, i) => rows.map(({ club }) => [club, i])));
		return [...world.squads.flatMap((squad, club) => squad.map((c) => _objectSpread2(_objectSpread2({}, computerPage(club, c).season), {}, {
			id: null,
			name: c.name,
			club,
			division: division.get(club),
			role: c.role,
			age: c.age
		}))), ...world.members.flatMap(({ career: c }, id) => c.season === season ? [_objectSpread2(_objectSpread2({}, realPage(id, c).season), {}, {
			id,
			name: c.name,
			club: c.club,
			division: division.get(c.club),
			role: c.position,
			age: tuning.firstAge + season - 1
		})] : [])];
	}
	/** Anyone in the world: a real player by their number, or a computer player by their club and name. */
	function pageOf(world, who) {
		var _world$history, _world$squads$club;
		if (typeof who === "number") return world.members[who] ? realPage(who, world.members[who].career, wonBy((_world$history = world.history) !== null && _world$history !== void 0 ? _world$history : noHistory, who)) : null;
		const { club, name } = typeof who === "object" && who !== null ? who : {};
		const found = typeof club === "number" ? (_world$squads$club = world.squads[club]) === null || _world$squads$club === void 0 ? void 0 : _world$squads$club.find((c) => c.name === name) : void 0;
		return found ? computerPage(club, found) : null;
	}
	/** Everyone at a club, real and computer players alike, by position and then best first. */
	function squadOf(world, club) {
		const average = (ratings, matches) => matches > 0 ? ratings / matches : null;
		const did = (what, rating) => what === "started" ? rating.toFixed(1) : what === "sub" ? `${rating.toFixed(1)} sub` : what;
		return [...world.squads[club].map((c) => ({
			id: null,
			name: c.name,
			role: c.role,
			age: c.age,
			ability: c.ability,
			form: c.form,
			matches: c.matches,
			starts: c.starts,
			goals: c.goals,
			average: average(c.ratings, c.matches),
			last: c.out > 0 ? "injured" : c.last ? did(c.last.did, c.last.rating) : ""
		})), ...active(world).filter(({ career }) => career.club === club).map(({ id, career: c }) => {
			var _c$lastReport;
			const { matches, starts, ratings, goals = 0 } = c.history[c.history.length - 1];
			const match = (_c$lastReport = c.lastReport) === null || _c$lastReport === void 0 ? void 0 : _c$lastReport.match;
			return {
				id,
				name: c.name,
				role: c.position,
				age: age(c),
				ability: ability(c),
				form: c.form,
				matches,
				starts,
				goals,
				average: average(ratings, matches),
				last: match ? did(match.started ? "started" : "sub", match.rating) : ""
			};
		})].sort((a, b) => roles.indexOf(a.role) - roles.indexOf(b.role) || b.ability - a.ability);
	}
	// src/server/host.ts
	/** Something a person can fix or needs to know. The page shows the message. */
	var Refused = class extends Error {};
	var zone = new Intl.DateTimeFormat("en-GB", {
		timeZone: "Pacific/Auckland",
		hour: "numeric",
		hourCycle: "h23"
	});
	var hour = 36e5;
	var day = 24 * hour;
	/** The next 7am or 7pm in New Zealand after this moment, wherever the server is. Still right when the clocks change. */
	function nextKickOff(after) {
		let at = (Math.floor(after / hour) + 1) * hour;
		while (!tuning.kickOffHours.includes(Number(zone.format(at)))) at += hour;
		return at;
	}
	/**
	* Characters nobody can see: controls, joiners, direction marks, tags, private ones and broken halves (which goja turns into U+FFFD).
	* Numbers rather than a pattern, because goja, which runs this on the games site, misreads \p{C} and would take out ordinary letters.
	*/
	var unseen = [
		[0, 31],
		[127, 159],
		[173, 173],
		[1536, 1541],
		[1564, 1564],
		[1757, 1757],
		[1807, 1807],
		[2192, 2193],
		[2274, 2274],
		[6158, 6158],
		[8203, 8207],
		[8232, 8238],
		[8288, 8303],
		[55296, 63743],
		[64976, 65007],
		[65279, 65279],
		[65520, 65535],
		[69821, 69821],
		[69837, 69837],
		[78896, 78911],
		[113824, 113827],
		[119155, 119162],
		[917504, 917631],
		[983040, 1114111]
	];
	var seen = (c) => !unseen.some(([from, to]) => c.codePointAt(0) >= from && c.codePointAt(0) <= to);
	/** So nobody can look like they have someone else's name or none at all. */
	var cleanName = (name) => [...name.normalize("NFKC")].filter(seen).join("").replace(/\s+/g, " ").trim();
	var luck = () => randomInt(2 ** 31);
	var isOne = (all, value) => all.includes(value);
	var fields = (value) => typeof value === "object" && value !== null ? value : {};
	var Host = class {
		constructor(store, now, testing = false, following = nextKickOff) {
			var _store$load;
			_defineProperty(this, "store", void 0);
			_defineProperty(this, "testing", void 0);
			_defineProperty(this, "following", void 0);
			_defineProperty(this, "state", void 0);
			_defineProperty(this, "shown", /* @__PURE__ */ new Map());
			_defineProperty(this, "signUps", /* @__PURE__ */ new Map());
			this.store = store;
			this.testing = testing;
			this.following = following;
			this.state = (_store$load = store.load()) !== null && _store$load !== void 0 ? _store$load : {
				world: newWorld(luck()),
				nextAt: following(now),
				accounts: /* @__PURE__ */ new Map()
			};
			store.save(this.state);
		}
		/** The new state counts only once it is safely saved. */
		keep(change) {
			const next = _objectSpread2(_objectSpread2({}, this.state), change);
			this.store.save(next);
			this.state = next;
		}
		/** Plays every match that is due, including any missed while the server was off. */
		tick(now) {
			let played = 0;
			for (; this.state.nextAt <= now; played++) this.keep({
				world: this.playWeek(),
				nextAt: this.following(this.state.nextAt)
			});
			return played;
		}
		/** Plays a week, and notes what each person would want to know about it if they weren't here. */
		playWeek() {
			const { world } = this.state;
			const next = playWorldWeek(world);
			const number = (world.season - 1) * weeksPerSeason + world.week;
			const ended = next.season > world.season;
			const won = (id) => ended ? wonBy(next.history, id).filter((w) => w.season === world.season).map(({ what, division }) => `${what === "team" ? "a place in the " : ""}${awardNames[what]} in Division ${division + 1}`) : [];
			return _objectSpread2(_objectSpread2({}, next), {}, { members: next.members.map((m, id) => {
				var _next$news$before$clu;
				const before = world.members[id].career;
				if (m.pretend || careerOver(before)) return m;
				const big = ((_next$news$before$clu = next.news[before.club]) !== null && _next$news$before$clu !== void 0 ? _next$news$before$clu : []).filter((n) => n.big && n.about !== id && n.season === world.season && n.week === world.week);
				return _objectSpread2(_objectSpread2({}, m), {}, { missed: addWeek(m.missed, before, m.career, number, big.map((n) => n.text), won(id)) });
			}) });
		}
		/** Answers one request. `who` is an account the sign-in has vouched for, `from` is their internet connection. Nothing in `body` is trusted. */
		ask(who, body, now, from = "") {
			var _this$state$accounts$;
			this.tick(now);
			const request = fields(body);
			const { world } = this.state;
			const id = (_this$state$accounts$ = this.state.accounts.get(who)) !== null && _this$state$accounts$ !== void 0 ? _this$state$accounts$ : null;
			const mine = id === null ? null : world.members[id].career;
			const going = () => {
				if (id === null || !mine || careerOver(mine)) throw new Refused("You don’t have a player in this world");
				return {
					id,
					career: mine
				};
			};
			const test = () => {
				if (!this.testing) throw new Refused("Only a test server does that");
			};
			let offers = [];
			switch (request.do) {
				case "look": break;
				case "offers":
					offers = this.offer(who, request.position);
					break;
				case "join":
					if (mine && !careerOver(mine)) throw new Refused(`You already have a player: ${mine.name}`);
					this.join(who, request, now, from);
					break;
				case "plan": {
					const { id, career } = going();
					const sent = fields(request.split);
					const split = {
						training: Number(sent.training),
						recovery: Number(sent.recovery),
						prep: Number(sent.prep),
						manager: Number(sent.manager)
					};
					const spent = Object.values(split);
					if (spent.some((n) => !Number.isInteger(n) || n < 0) || spent.reduce((a, b) => a + b) > tuning.energyPerWeek) throw new Refused("That isn’t a plan you can make");
					if (!isOne(Object.keys(skillNames), request.focus)) throw new Refused("That isn’t something you can train");
					this.keep({ world: setCareer(world, id, _objectSpread2(_objectSpread2({}, career), {}, {
						split,
						focus: request.focus
					})) });
					break;
				}
				case "answer": {
					const { id, career } = going();
					if (!windowOpen(career)) throw new Refused("You have no offers to answer now");
					const offer = request.move === "stay" ? null : worldOffers(world, id).find((o) => o.club === request.club && o.move === request.move);
					if (offer === void 0) throw new Refused("That offer has gone. These are the ones you have now");
					this.keep({ world: answer(world, id, offer) });
					break;
				}
				case "retire": {
					const { id, career } = going();
					if (career.season + tuning.firstAge - 1 < tuning.retireFrom) throw new Refused(`You can’t retire before ${tuning.retireFrom}`);
					this.keep({ world: retire(world, id, request.stop === true) });
					break;
				}
				case "seen":
					var _world$members$id$mis;
					if (id !== null && ((_world$members$id$mis = world.members[id].missed) === null || _world$members$id$mis === void 0 ? void 0 : _world$members$id$mis.upTo) === request.upTo) this.keep({ world: _objectSpread2(_objectSpread2({}, world), {}, { members: world.members.map((m, n) => n === id ? _objectSpread2(_objectSpread2({}, m), {}, { missed: void 0 }) : m) }) });
					break;
				case "play":
					test();
					this.keep({ world: this.playWeek() });
					break;
				case "pretend":
					test();
					this.pretend(5);
					break;
				case "reset":
					test();
					this.keep({
						world: newWorld(luck()),
						accounts: /* @__PURE__ */ new Map()
					});
					this.shown.clear();
					break;
				default: throw new Refused("The game doesn’t know how to do that");
			}
			return _objectSpread2(_objectSpread2({}, this.view(who, request, now)), {}, { offers });
		}
		offer(who, position) {
			var _this$shown$get$seed, _this$shown$get;
			if (!isOne(positions, position)) throw new Refused("Pick a position first");
			const seed = (_this$shown$get$seed = (_this$shown$get = this.shown.get(who)) === null || _this$shown$get === void 0 ? void 0 : _this$shown$get.seed) !== null && _this$shown$get$seed !== void 0 ? _this$shown$get$seed : luck();
			const offers = joinOffers(this.state.world, seed, position);
			if (offers.length === 0) throw new Refused("Every club is full at the moment");
			this.shown.delete(who);
			this.shown.set(who, {
				seed,
				clubs: offers.map((o) => o.club)
			});
			for (const oldest of this.shown.keys()) {
				if (this.shown.size <= 1e4) break;
				this.shown.delete(oldest);
			}
			return offers;
		}
		join(who, request, now, from) {
			var _this$shown$get2, _this$signUps$get;
			const { world, accounts } = this.state;
			const name = typeof request.name === "string" ? cleanName(request.name) : "";
			if (name.length < 1 || name.length > 30) throw new Refused("Your name needs 1 to 30 characters");
			const { position, strongest } = request;
			if (!isOne(positions, position)) throw new Refused("Pick a position first");
			if (!isOne(Object.keys(skillNames), strongest)) throw new Refused("Pick what you’re best at");
			const club = (_this$shown$get2 = this.shown.get(who)) === null || _this$shown$get2 === void 0 ? void 0 : _this$shown$get2.clubs.find((c) => c === request.club);
			if (club === void 0 || isFull(world, club, position)) throw new Refused("That offer has gone. Pick your position again to see new ones");
			const recent = ((_this$signUps$get = this.signUps.get(from)) !== null && _this$signUps$get !== void 0 ? _this$signUps$get : []).filter((at) => now - at < day);
			if (!this.testing && recent.length >= tuning.newPlayersPerDay) throw new Refused("Too many new players have been made from your internet connection today. Try again tomorrow");
			const next = join(world, luck(), {
				name,
				position,
				strongest,
				club
			});
			this.keep({
				world: next,
				accounts: new Map(accounts).set(who, next.members.length - 1)
			});
			this.shown.delete(who);
			for (const [address, times] of this.signUps) if (now - times[times.length - 1] >= day) this.signUps.delete(address);
			this.signUps.set(from, [...recent, now]);
		}
		/** How many real people have a career going. */
		get people() {
			return countGoing(this.state.world);
		}
		/** Adds players whose choices the computer makes, for testing. */
		pretend(count) {
			let { world } = this.state;
			for (let i = 0; i < count; i++) {
				const seed = luck();
				const position = positions[seed % positions.length];
				const offers = joinOffers(world, seed, position);
				if (offers.length === 0) break;
				world = join(world, seed, {
					name: `Pretend ${world.members.length + 1}`,
					position,
					strongest: null,
					club: offers[seed % offers.length].club
				}, true);
			}
			this.keep({ world });
		}
		view(who, looking, now) {
			var _accounts$get, _world$members$id$mis2, _world$news$club;
			const { world, accounts, nextAt } = this.state;
			const id = (_accounts$get = accounts.get(who)) !== null && _accounts$get !== void 0 ? _accounts$get : null;
			const career = id === null ? null : world.members[id].career;
			const over = !career || careerOver(career);
			const club = typeof looking.club === "number" && world.squads[looking.club] ? looking.club : career === null || career === void 0 ? void 0 : career.club;
			return {
				season: world.season,
				week: world.week,
				wait: nextAt - now,
				people: countGoing(world),
				tables: world.tables,
				testing: this.testing,
				you: id === null || !career ? null : {
					id,
					career: _objectSpread2(_objectSpread2({}, career), {}, {
						seed: 0,
						tables: []
					}),
					chance: over ? null : yourChance(world, id),
					offers: !over && windowOpen(career) ? worldOffers(world, id) : [],
					missed: (_world$members$id$mis2 = world.members[id].missed) !== null && _world$members$id$mis2 !== void 0 ? _world$members$id$mis2 : null
				},
				squad: club === void 0 ? null : {
					club,
					formation: setupOf(world, club).formation,
					rows: squadOf(world, club),
					moves: world.moves.filter((m) => m.from === club || m.to === club),
					news: (_world$news$club = world.news[club]) !== null && _world$news$club !== void 0 ? _world$news$club : []
				},
				match: id === null ? null : matchOf(world.lineups, id),
				best: bestReal(world.lineups),
				results: world.lineups.map(({ home, away, us, them }) => ({
					home,
					away,
					us,
					them
				})),
				other: matchAt(world.lineups, looking.match),
				player: pageOf(world, looking.player),
				history: looking.history === void 0 ? null : historyOf(world, looking.history),
				leaders: world.leaders ? {
					season: world.leaders.season,
					week: world.leaders.week,
					divisions: world.leaders.divisions,
					you: id !== null && world.leaders.places[id] || {}
				} : null,
				offers: []
			};
		}
	};
	/** One season's awards at a time, as the whole list keeps growing. The latest, unless they asked for another. */
	function historyOf({ history = noHistory }, season) {
		var _ref, _seasons$find;
		const { seasons, records, fame } = history;
		return {
			champions: seasons.map((s) => ({
				season: s.season,
				clubs: s.divisions.map((d) => d.champions)
			})),
			season: (_ref = (_seasons$find = seasons.find((s) => s.season === season)) !== null && _seasons$find !== void 0 ? _seasons$find : seasons[seasons.length - 1]) !== null && _ref !== void 0 ? _ref : null,
			records,
			fame
		};
	}
	var countGoing = (world) => world.members.reduce((n, m) => n + Number(!careerOver(m.career)), 0);
	// src/server/signin.ts
	/** Someone's internet connection. Homes get a whole block of the newer addresses, so only the first half of one counts. */
	function connection(address) {
		var _end$split$filter;
		if (!address.includes(":") || address.includes(".")) return address;
		const [start, end] = address.split("::");
		const first = start.split(":").filter(Boolean);
		const last = (_end$split$filter = end === null || end === void 0 ? void 0 : end.split(":").filter(Boolean)) !== null && _end$split$filter !== void 0 ? _end$split$filter : [];
		return [
			...first,
			...Array(Math.max(0, 8 - first.length - last.length)).fill("0"),
			...last
		].slice(0, 4).join(":");
	}
	// \0node:sqlite
	var DatabaseSync = globalThis.DatabaseSync;
	// src/server/store.ts
	var _excluded = ["members"];
	var version = 1;
	var Store = class {
		constructor(path) {
			_defineProperty(this, "db", void 0);
			_defineProperty(this, "saved", null);
			this.db = new DatabaseSync(path);
			this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS world (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, next_at INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS members (id INTEGER PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS accounts (key TEXT PRIMARY KEY, member INTEGER NOT NULL);
    `);
		}
		load() {
			const row = this.db.prepare("SELECT version, next_at, body FROM world").get();
			if (!row) return null;
			if (row.version !== version) throw new Error(`This world was saved by version ${row.version}, and this server reads version ${version}`);
			const members = this.db.prepare("SELECT body FROM members ORDER BY id").all().map((m) => JSON.parse(m.body));
			const shell = _objectSpread2({
				lineups: [],
				news: {}
			}, JSON.parse(row.body));
			const accounts = new Map(this.db.prepare("SELECT key, member FROM accounts").all().map((a) => [a.key, a.member]));
			this.saved = {
				world: setTables(_objectSpread2(_objectSpread2({}, shell), {}, { members }), shell.tables),
				nextAt: row.next_at,
				accounts
			};
			return this.saved;
		}
		/** Writes only what has changed since the last save. */
		save(state) {
			const { world, nextAt, accounts } = state;
			const old = this.saved;
			const { members } = world, shell = _objectWithoutProperties(world, _excluded);
			const sameWorld = old && Object.keys(shell).every((k) => old.world[k] === world[k]);
			this.db.exec("BEGIN IMMEDIATE");
			try {
				if (!sameWorld || old.nextAt !== nextAt) this.db.prepare("INSERT OR REPLACE INTO world VALUES (1, ?, ?, ?)").run(version, nextAt, JSON.stringify(shell));
				const put = this.db.prepare("INSERT OR REPLACE INTO members VALUES (?, ?)");
				members.forEach((m, id) => {
					if (m !== (old === null || old === void 0 ? void 0 : old.world.members[id])) put.run(id, JSON.stringify(_objectSpread2(_objectSpread2({}, m), {}, { career: _objectSpread2(_objectSpread2({}, m.career), {}, { tables: null }) })));
				});
				if (old && old.world.members.length > members.length) this.db.prepare("DELETE FROM members WHERE id >= ?").run(members.length);
				if (accounts !== (old === null || old === void 0 ? void 0 : old.accounts)) {
					this.db.exec("DELETE FROM accounts");
					const add = this.db.prepare("INSERT INTO accounts VALUES (?, ?)");
					for (const [key, member] of accounts) add.run(key, member);
				}
				this.db.exec("COMMIT");
			} catch (error) {
				this.db.exec("ROLLBACK");
				throw error;
			}
			this.saved = state;
		}
		close() {
			this.db.close();
		}
	};
	// src/server/rules.ts
	var host;
	var problem = (error) => ({
		status: 400,
		body: JSON.stringify({ error })
	});
	Object.assign(globalThis, { rules: {
		open(now, testing, fast) {
			host = new Host(new Store(""), now, testing, fast > 0 ? (after) => after + fast * 1e3 : nextKickOff);
		},
		tick: (now) => host.tick(now),
		people: () => host.people,
		ask(who, text, now, address) {
			let body;
			try {
				body = JSON.parse(text);
			} catch (_unused) {
				return problem("The game couldn’t read that");
			}
			try {
				return {
					status: 200,
					body: JSON.stringify(host.ask(who, body, now, connection(address)))
				};
			} catch (error) {
				if (error instanceof Refused) return problem(error.message);
				throw error;
			}
		}
	} });
})();
