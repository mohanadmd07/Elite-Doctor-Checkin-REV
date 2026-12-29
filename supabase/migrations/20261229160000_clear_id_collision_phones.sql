-- Clear 21 ID-collision contaminated phone numbers (only if still holding the wrong doctor's number).
-- Prevents WhatsApp mentions from paging the wrong physician (e.g., ID 478 Walid Amber paging
-- Dr. Riham Ebrahim NICU at 01228717661).

UPDATE public.doctors
SET mobile_number = '', updated_at = NOW()
WHERE (id, mobile_number) IN (
  ('478', '01228717661'),   -- Walid Amber . . had Riham Ebrahim (NICU) phone
  ('562', '01550189963'),   -- Abdelrhman Mahmoud had Ranya Swed phone
  ('567', '01156565900'),   -- Eslam Hamdy had Sherif Marawan phone
  ('510', '01274709989'),   -- Amr Raghab had Moustafa El Sayed phone
  ('480', '01062103243'),   -- Majed saad Malika had Mamdoh Shams phone
  ('538', '01098619959'),   -- Moustafa Abd Elnaby had Ahmed Elgizawy phone
  ('286', '01001469273'),   -- Ayman Ibrahim had Hany Adel phone
  ('340', '01112568416'),   -- Ahmed Hasanen had Mohamed Salah phone
  ('515', '01004670691'),   -- ragab Elbeltagy had Mahmoud Hashiesh phone
  ('295', '01127791717'),   -- Ahmed Mohamed Abass had Mohamed Mohy phone
  ('227', '01157424848'),   -- Magdy aleryan had Ossama Refaay phone
  ('417', '01222899191'),   -- Ahmed Elsaied Awad had Gamal ElGHeriany phone
  ('616', '01005084562'),   -- Haytham Elmohamdy had Sara Salama phone
  ('594', '01001633564'),   -- Ahmed Saad elden had Wael Khedr phone
  ('455', '01005080623'),   -- Ahmed Helmy had Ghada Elsayaad phone
  ('3113', '01221596270'),  -- Maya Mohamed had Hussain Abdulaziz phone
  ('415', '01222148642'),   -- Bassem Aboghonima had Abdelsalam Alaskary phone
  ('519', '01092936216'),   -- Mostafa Abdelaziz had Mahmoud Nawar phone
  ('497', '01000918711'),   -- Azza Al-Shenety had Hossam abdelhaleem phone
  ('264', '01285802930'),   -- Sahar Karadawy had Abdullah Maher phone
  ('399', '01026884808')    -- Ahmed Gouda had Moustafa ELHarony phone
);

UPDATE public.checkins
SET mobile_number = ''
WHERE (doctor_id, mobile_number) IN (
  ('478', '01228717661'), ('562', '01550189963'), ('567', '01156565900'),
  ('510', '01274709989'), ('480', '01062103243'), ('538', '01098619959'),
  ('286', '01001469273'), ('340', '01112568416'), ('515', '01004670691'),
  ('295', '01127791717'), ('227', '01157424848'), ('417', '01222899191'),
  ('616', '01005084562'), ('594', '01001633564'), ('455', '01005080623'),
  ('3113', '01221596270'), ('415', '01222148642'), ('519', '01092936216'),
  ('497', '01000918711'), ('264', '01285802930'), ('399', '01026884808')
);

UPDATE public.monthly_checkins
SET mobile_number = ''
WHERE (doctor_id, mobile_number) IN (
  ('478', '01228717661'), ('562', '01550189963'), ('567', '01156565900'),
  ('510', '01274709989'), ('480', '01062103243'), ('538', '01098619959'),
  ('286', '01001469273'), ('340', '01112568416'), ('515', '01004670691'),
  ('295', '01127791717'), ('227', '01157424848'), ('417', '01222899191'),
  ('616', '01005084562'), ('594', '01001633564'), ('455', '01005080623'),
  ('3113', '01221596270'), ('415', '01222148642'), ('519', '01092936216'),
  ('497', '01000918711'), ('264', '01285802930'), ('399', '01026884808')
);
