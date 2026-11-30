insert into public.clusters (
  id, scope, category, label, centroid_lat, centroid_lng, tag_set,
  report_count, unique_contributor_count, status
) values
  (
    '00000000-0000-4000-8000-000000000101', 'public', 'water',
    'Sector 4, Udaipur', 24.5854, 73.7125,
    array['sector4', 'supply', 'water'], 2, 2, 'open'
  ),
  (
    '00000000-0000-4000-8000-000000000102', 'public', 'roads',
    'Hiran Magri, Udaipur', 24.5767, 73.7042,
    array['potholes', 'road', 'safety'], 1, 1, 'open'
  ),
  (
    '00000000-0000-4000-8000-000000000201', 'personal', 'education',
    'Personal · Education', null, null,
    array['exam', 'focus', 'study'], 2, 2, 'open'
  ),
  (
    '00000000-0000-4000-8000-000000000301', 'business', 'customers',
    'Business · Customers', null, null,
    array['ads', 'customers', 'marketing'], 2, 2, 'open'
  )
on conflict (id) do nothing;

insert into public.reports (
  id, contributor_id, scope, transcript, title, summary, category, severity,
  severity_reason, location_text, lat, lng, responsible_party, language,
  tags, tag_set, visibility, consent, cluster_id, created_at
) values
  (
    '00000000-0000-4000-8000-000000000401',
    '00000000-0000-4000-8000-000000000501',
    'public',
    'Sector 4 mein paani nahi aa raha.',
    'No water supply in Sector 4',
    'Residents in Sector 4 say their water supply has stopped.',
    'water', 4, 'Affects daily household needs across the area.',
    'Sector 4, Udaipur', 24.5854, 73.7125, 'Municipal water department',
    'Hindi', array['sector4', 'supply', 'water'],
    array['sector4', 'supply', 'water'], 'community', true,
    '00000000-0000-4000-8000-000000000101', now() - interval '3 days'
  ),
  (
    '00000000-0000-4000-8000-000000000402',
    '00000000-0000-4000-8000-000000000502',
    'public',
    'Teen din se sector 4 mein paani nahi hai.',
    'Water outage lasting three days',
    'A second resident reports no water in Sector 4 for three days.',
    'water', 4, 'The outage has continued for several days.',
    'Sector 4, Udaipur', 24.5861, 73.7132, 'Municipal water department',
    'Hindi', array['sector4', 'supply', 'water'],
    array['sector4', 'supply', 'water'], 'community', true,
    '00000000-0000-4000-8000-000000000101', now() - interval '2 days'
  ),
  (
    '00000000-0000-4000-8000-000000000403',
    '00000000-0000-4000-8000-000000000503',
    'public',
    'Road mein bade gaddhe hain.',
    'Potholes on the road',
    'Large potholes are making the road difficult and unsafe to use.',
    'roads', 3, 'Potholes can damage vehicles and create a safety risk.',
    'Hiran Magri, Udaipur', 24.5767, 73.7042, 'Municipal roads department',
    'Hindi', array['potholes', 'road', 'safety'],
    array['potholes', 'road', 'safety'], 'community', true,
    '00000000-0000-4000-8000-000000000102', now() - interval '1 day'
  ),
  (
    '00000000-0000-4000-8000-000000000404',
    '00000000-0000-4000-8000-000000000504',
    'personal',
    'Main exam clear nahi kar pa raha, padhai pe dhyan nahi lagta.',
    'Having trouble focusing on exam preparation',
    'The speaker is struggling to focus while studying for exams.',
    'education', 3, 'The issue is affecting study and exam preparation.',
    null, null, null, 'Education or study-skills counsellor',
    'Hindi', array['exam', 'focus', 'study'],
    array['exam', 'focus', 'study'], 'community', true,
    '00000000-0000-4000-8000-000000000201', now() - interval '4 days'
  ),
  (
    '00000000-0000-4000-8000-000000000405',
    '00000000-0000-4000-8000-000000000505',
    'personal',
    'I keep losing focus when I prepare for exams.',
    'Difficulty concentrating on exam study',
    'The speaker has difficulty staying focused during exam preparation.',
    'education', 3, 'The problem is interfering with exam preparation.',
    null, null, null, 'Education or study-skills counsellor',
    'English', array['exam', 'focus', 'study'],
    array['exam', 'focus', 'study'], 'community', true,
    '00000000-0000-4000-8000-000000000201', now() - interval '2 days'
  ),
  (
    '00000000-0000-4000-8000-000000000406',
    '00000000-0000-4000-8000-000000000506',
    'business',
    'Mere shop pe customers nahi aa rahe, ads kaise chalau?',
    'Small shop needs more customers',
    'A shop owner is not attracting enough customers and needs help with advertising.',
    'customers', 3, 'Low customer traffic is affecting business income.',
    null, null, null, 'Small-business marketing adviser',
    'Hindi', array['ads', 'customers', 'marketing'],
    array['ads', 'customers', 'marketing'], 'community', true,
    '00000000-0000-4000-8000-000000000301', now() - interval '5 days'
  ),
  (
    '00000000-0000-4000-8000-000000000407',
    '00000000-0000-4000-8000-000000000507',
    'business',
    'How do I bring customers to my neighbourhood store?',
    'Neighbourhood shop needs more customers',
    'A small business owner is looking for practical ways to reach more customers.',
    'customers', 3, 'The owner reports difficulty reaching potential customers.',
    null, null, null, 'Small-business marketing adviser',
    'English', array['ads', 'customers', 'marketing'],
    array['ads', 'customers', 'marketing'], 'community', true,
    '00000000-0000-4000-8000-000000000301', now() - interval '1 day'
  )
on conflict (id) do nothing;
