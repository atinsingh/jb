import { profileExperience } from './profile-experience';

// JOB-164: employers see the roles a candidate entered on their own profile, never résumé text.
describe('profileExperience', () => {
  it('keeps only title, company, location and dates, most recent first', () => {
    const roles = profileExperience([
      { title: 'Junior Developer', company: 'Startup', startDate: '2015-01', endDate: '2017-06', description: 'Old notes', achievements: ['Shipped v1'] },
      { title: 'Staff Engineer', company: 'Acme', location: 'London', startDate: '2021-03', current: true, achievements: ['Led migration'] },
      { title: 'Senior Developer', company: 'Globex', startDate: '2017-07', endDate: '2021-02' },
    ]);

    expect(roles).toEqual([
      { title: 'Staff Engineer', company: 'Acme', location: 'London', startDate: '2021-03', endDate: '', current: true },
      { title: 'Senior Developer', company: 'Globex', location: '', startDate: '2017-07', endDate: '2021-02', current: false },
      { title: 'Junior Developer', company: 'Startup', location: '', startDate: '2015-01', endDate: '2017-06', current: false },
    ]);
    expect(JSON.stringify(roles)).not.toMatch(/Old notes|Shipped v1|Led migration|description|achievements/);
  });

  it('drops blank rows, trims values and keeps entered order for dates it cannot read', () => {
    expect(profileExperience([
      { title: '  ', company: '' },
      { title: ' Consultant ', company: ' Self ', startDate: 'a while ago' },
      { title: 'Analyst', company: 'Initech', startDate: 'sometime' },
    ])).toEqual([
      { title: 'Consultant', company: 'Self', location: '', startDate: 'a while ago', endDate: '', current: false },
      { title: 'Analyst', company: 'Initech', location: '', startDate: 'sometime', endDate: '', current: false },
    ]);
  });

  it('treats a "Present" end date as current and orders by start date when the end date is unreadable', () => {
    const roles = profileExperience([
      { title: 'Junior Dev', company: 'OldCo', startDate: '2016-01', endDate: '2018-06' },
      { title: 'Staff Engineer', company: 'Acme', startDate: '2022-01', endDate: 'Present' },
      { title: 'Lead', company: 'Initech', startDate: '2019-02', endDate: 'whenever' },
      { title: 'Advisor', company: 'Board', startDate: '2023-05', endDate: '2024-01', current: true },
    ]);

    expect(roles.map((role) => [role.title, role.endDate, role.current])).toEqual([
      ['Advisor', '', true],
      ['Staff Engineer', '', true],
      ['Lead', 'whenever', false],
      ['Junior Dev', '2018-06', false],
    ]);
  });

  it('reads MM/YYYY dates', () => {
    const roles = profileExperience([
      { title: 'Earlier', company: 'A', startDate: '01/2015', endDate: '12/2018' },
      { title: 'Later', company: 'B', startDate: '03/2019', endDate: '11/2021' },
    ]);
    expect(roles.map((role) => role.title)).toEqual(['Later', 'Earlier']);
  });

  it('skips null and non-object entries instead of failing the search', () => {
    expect(profileExperience([null, 'x', { title: 'Analyst', company: 'Initech' }] as any).map((role) => role.title)).toEqual(['Analyst']);
  });

  it('returns an empty list when the profile has no experience', () => {
    expect(profileExperience(undefined)).toEqual([]);
    expect(profileExperience([])).toEqual([]);
  });
});
