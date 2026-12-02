// Ready-made psychometric assessments to start from. Choosing one when creating
// an assessment copies its dimensions and statements in; everything can then be
// edited before publishing (and nothing links back to the template).
//
// The statements are written for Signhire. They follow well-known, openly
// described ideas (the five broad personality traits, common models of
// motivation and leadership) but copy no published questionnaire.
//
// Shape: dimensions: [{ name, description, cluster, items: [[statement, reverse?]] }]
// A reversed statement is one where agreeing means LESS of the dimension.
const R = true;

export const PSYCH_TEMPLATES = {
  work_style: {
    name: 'Work Style Profile',
    description: 'A general picture of how a person works, built on the five broad personality traits. A good first assessment for most roles.',
    intro: 'This questionnaire is about how you usually think, feel and behave at work. There are no right or wrong answers. Answer honestly and do not spend too long on any one statement.',
    dimensions: [
      { name: 'Organisation and reliability', cluster: 'Getting things done', description: 'Planning, attention to detail and following through on commitments.', items: [
        ['I plan my work before I start it.'], ['I finish tasks well before the deadline.'], ['I double-check my work for mistakes.'], ['People can count on me to do what I said I would do.'],
        ['I often leave things until the last minute.', R], ['My work area and files tend to be disorganised.', R]] },
      { name: 'Drive and persistence', cluster: 'Getting things done', description: 'Energy for demanding goals and staying with a task when it gets hard.', items: [
        ['I set demanding goals for myself.'], ['I keep going when a task becomes difficult.'], ['I look for ways to do my work better than expected.'], ['I take the first step without waiting to be asked.'],
        ['I lose interest in a task once it becomes routine.', R], ['I am satisfied with doing just enough to get by.', R]] },
      { name: 'Sociability', cluster: 'Working with people', description: 'Comfort in company, readiness to speak up and to meet new people.', items: [
        ['I enjoy meeting new people at work.'], ['I find it easy to start a conversation with someone I do not know.'], ['I speak up in meetings.'], ['Working with others gives me energy.'],
        ['I prefer to keep to myself at work.', R], ['I find group discussions tiring.', R]] },
      { name: 'Cooperation', cluster: 'Working with people', description: 'Consideration for others, trust and willingness to help.', items: [
        ['I go out of my way to help a colleague who is struggling.'], ['I try to understand the other person\'s point of view before I respond.'], ['I assume people mean well until I have a reason to think otherwise.'], ['I stay polite even when I disagree.'],
        ['I find it hard to work with people whose opinions differ from mine.', R], ['I put my own interests ahead of the team\'s.', R]] },
      { name: 'Composure under pressure', cluster: 'Handling demands', description: 'Staying calm, steady and clear-headed when things go wrong.', items: [
        ['I stay calm when things go wrong.'], ['I recover quickly after a setback.'], ['I can think clearly when I am under pressure.'], ['Criticism does not upset me for long.'],
        ['I worry about things that might go wrong.', R], ['Small problems at work put me in a bad mood.', R]] },
      { name: 'Curiosity and openness to change', cluster: 'Handling demands', description: 'Interest in new ideas, learning and different ways of doing things.', items: [
        ['I enjoy learning how to do things I have never done before.'], ['I like to try a new approach even when the old one works.'], ['I ask questions to understand why things are done the way they are.'], ['I adapt quickly when plans change.'],
        ['I prefer to keep doing things the way I have always done them.', R], ['New ideas at work tend to make me uneasy.', R]] },
    ],
  },
  leadership: {
    name: 'Leadership Style',
    description: 'How a person leads others: setting direction, deciding, developing people and holding to account. For supervisors and managers.',
    intro: 'This questionnaire is about how you usually lead and work with the people who report to you. There are no right or wrong answers. Answer as you really are, not as you think a leader should be.',
    dimensions: [
      { name: 'Direction and vision', cluster: 'Setting the course', description: 'Making the goal clear and showing how the work connects to it.', items: [
        ['I explain to my team why our work matters.'], ['I make sure everyone knows what we are trying to achieve.'], ['I turn broad goals into clear priorities.'], ['I talk with my team about where we should be a year from now.'],
        ['I leave it to people to work out the priorities for themselves.', R]] },
      { name: 'Decision making', cluster: 'Setting the course', description: 'Deciding in good time, on the facts, and standing by the decision.', items: [
        ['I make a decision once I have enough information, even if some is missing.'], ['I look at the facts before I form an opinion.'], ['I ask people who will be affected before I decide.'], ['I take responsibility for my decisions when they turn out badly.'],
        ['I put off difficult decisions for as long as I can.', R]] },
      { name: 'Developing people', cluster: 'Leading people', description: 'Coaching, giving feedback and creating chances to grow.', items: [
        ['I give people feedback that helps them improve.'], ['I give people tasks that stretch their abilities.'], ['I make time to coach the people who report to me.'], ['I notice good work and say so.'],
        ['I find it quicker to do a task myself than to teach someone else.', R]] },
      { name: 'Delegation and trust', cluster: 'Leading people', description: 'Handing over real responsibility and letting people get on with it.', items: [
        ['I hand over important work, not only routine tasks.'], ['Once I have delegated a task, I let the person decide how to do it.'], ['I trust my team to deliver without checking on them constantly.'], ['I make clear what result I expect and by when.'],
        ['I need to check every detail of my team\'s work.', R]] },
      { name: 'Accountability', cluster: 'Delivering results', description: 'Keeping to standards and dealing with poor performance fairly and promptly.', items: [
        ['I follow up to make sure that what was agreed gets done.'], ['I raise poor performance with the person concerned without delay.'], ['I hold myself to the same standards I set for others.'], ['I apply the rules in the same way to everyone.'],
        ['I avoid difficult conversations about performance.', R]] },
    ],
  },
  motivation: {
    name: 'Motivation and Work Values',
    description: 'What a person looks for in their work: achievement, independence, recognition, security, purpose and growth. Useful for fit with a role and a team.',
    intro: 'This questionnaire is about what matters to you in your work. There are no right or wrong answers, and no value is better than another. Answer according to what is true for you.',
    dimensions: [
      { name: 'Achievement', cluster: 'What drives me', description: 'Wanting to reach demanding goals and to see measurable results.', items: [
        ['I am at my best when I have a demanding target to reach.'], ['I like to measure my results against a clear standard.'], ['I feel restless when I am not making progress.'], ['Doing a job well matters more to me than finishing it quickly.']] },
      { name: 'Independence', cluster: 'What drives me', description: 'Wanting freedom to decide how the work is done.', items: [
        ['I do my best work when I can decide how to do it.'], ['I like to organise my own time.'], ['I prefer to be given a goal rather than detailed instructions.'],
        ['I am most comfortable when someone tells me exactly what to do.', R]] },
      { name: 'Recognition', cluster: 'What I value in return', description: 'Wanting good work to be seen and acknowledged.', items: [
        ['It matters to me that my work is noticed.'], ['Being thanked for good work makes me want to do more.'], ['I like it when my contribution is mentioned in front of others.'],
        ['I do not mind if nobody knows who did the work.', R]] },
      { name: 'Security and stability', cluster: 'What I value in return', description: 'Wanting a predictable job, a steady income and clear rules.', items: [
        ['A steady, predictable job is important to me.'], ['I like to know exactly what is expected of me.'], ['I would choose a secure job over a better paid but uncertain one.'],
        ['I enjoy work where I never know what the next day will bring.', R]] },
      { name: 'Purpose and service', cluster: 'What gives work meaning', description: 'Wanting the work to be useful to other people or to society.', items: [
        ['I need to feel that my work is useful to other people.'], ['I would accept a lower salary for work I believe in.'], ['I like to see how my work improves someone\'s life.'], ['I care about what the organisation I work for stands for.']] },
      { name: 'Growth and learning', cluster: 'What gives work meaning', description: 'Wanting to build new skills and take on more over time.', items: [
        ['I look for work that teaches me something new.'], ['I am willing to take on a difficult task in order to learn from it.'], ['I ask for feedback so that I can improve.'],
        ['I am content to keep doing what I already know how to do.', R]] },
    ],
  },
  teamwork: {
    name: 'Teamwork and Collaboration',
    description: 'How a person works in a team: communicating, being dependable, handling disagreement, supporting others and taking feedback.',
    intro: 'This questionnaire is about how you usually work with other people in a team. There are no right or wrong answers. Answer honestly, based on what you actually do.',
    dimensions: [
      { name: 'Communication', cluster: 'Working together', description: 'Sharing information clearly and listening to others.', items: [
        ['I keep my team informed about what I am working on.'], ['I listen without interrupting.'], ['I check that I have understood before I act on what someone told me.'], ['I say so early when I see a problem coming.'],
        ['I keep information to myself until someone asks for it.', R]] },
      { name: 'Dependability', cluster: 'Working together', description: 'Doing one\'s share and keeping commitments to the team.', items: [
        ['I do my share of the team\'s work.'], ['I deliver what I promised to my teammates, when I promised it.'], ['I let the team know in good time if I cannot meet a commitment.'], ['I am on time for meetings.'],
        ['I count on others to pick up what I did not finish.', R]] },
      { name: 'Handling disagreement', cluster: 'When things get difficult', description: 'Dealing with conflict openly, calmly and fairly.', items: [
        ['I raise a disagreement directly with the person concerned.'], ['I look for a solution that works for both sides.'], ['I can disagree with someone and still work well with them.'], ['I stay calm when a discussion becomes heated.'],
        ['I avoid people I have had a disagreement with.', R]] },
      { name: 'Support for others', cluster: 'When things get difficult', description: 'Helping teammates and sharing credit.', items: [
        ['I offer help when I see a teammate under pressure.'], ['I share what I know so that others can do their work.'], ['I give credit to the people who did the work.'], ['I am pleased when a teammate succeeds.'],
        ['I concentrate on my own tasks and leave others to manage theirs.', R]] },
      { name: 'Openness to feedback', cluster: 'Getting better together', description: 'Asking for, accepting and acting on feedback.', items: [
        ['I ask my teammates how I could do my work better.'], ['I thank people who point out my mistakes.'], ['I change how I work when I receive useful feedback.'], ['I admit it when I am wrong.'],
        ['I become defensive when my work is criticised.', R]] },
    ],
  },
  integrity: {
    name: 'Integrity and Work Ethic',
    description: 'Honesty, respect for rules, sense of responsibility and care in the work. Often used for roles handling money, data or safety.',
    intro: 'This questionnaire is about how you approach your responsibilities at work. There are no right or wrong answers. Answer honestly: describe how you really are, not how you would like to be seen.',
    dimensions: [
      { name: 'Honesty', cluster: 'Trustworthiness', description: 'Telling the truth and dealing openly, also when it is uncomfortable.', items: [
        ['I tell the truth even when it puts me in a bad light.'], ['I report my own mistakes instead of hoping nobody notices.'], ['I give an honest account of my results, including the weak ones.'], ['I return what does not belong to me.'],
        ['A small lie is acceptable if it avoids trouble.', R]] },
      { name: 'Respect for rules', cluster: 'Trustworthiness', description: 'Following procedures and policies, also when nobody is checking.', items: [
        ['I follow procedures even when a shortcut would be faster.'], ['I keep to the rules whether or not someone is watching.'], ['I ask before I do something I am not sure is allowed.'], ['I keep confidential information confidential.'],
        ['Rules are for people who cannot think for themselves.', R]] },
      { name: 'Responsibility', cluster: 'Ownership', description: 'Owning one\'s tasks and their consequences.', items: [
        ['I take responsibility for the results of my work.'], ['When something goes wrong in my area, I deal with it myself.'], ['I keep my promises.'], ['I speak up when I see something that could harm the organisation.'],
        ['When a problem appears, I first look for who else is to blame.', R]] },
      { name: 'Diligence', cluster: 'Ownership', description: 'Working carefully and steadily, and using time at work for work.', items: [
        ['I give my full attention to my work during working hours.'], ['I do a task properly even when nobody will check it.'], ['I arrive on time and ready to work.'], ['I keep working at the same pace when my supervisor is away.'],
        ['I do the minimum needed to avoid complaints.', R]] },
    ],
  },
};

// What the "start from" list shows
export const templateList = () => Object.entries(PSYCH_TEMPLATES).map(([key, t]) => ({
  key, name: t.name, description: t.description, intro: t.intro,
  dimensions: t.dimensions.length, statements: t.dimensions.reduce((n, d) => n + d.items.length, 0),
  dimension_names: t.dimensions.map((d) => d.name),
}));
// The content of one template in the shape the importer stores: [{ name, description, cluster, items: [{ prompt, reverse }] }]
export function templateStructure(key) {
  const t = Object.hasOwn(PSYCH_TEMPLATES, key) ? PSYCH_TEMPLATES[key] : null;
  return t ? { ...t, dimensions: t.dimensions.map((d) => ({ name: d.name, description: d.description, cluster: d.cluster, items: d.items.map(([prompt, reverse]) => ({ prompt, reverse: !!reverse })) })) } : null;
}
