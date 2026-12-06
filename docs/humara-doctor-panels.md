# Humara Doctor: the four web panels

What each Humara Doctor panel does and how the main tasks work. Written on 2026-12-06 from the demo accounts, browsing only: nothing was saved, submitted or deleted. Prices and fees below are what the demo setup showed that day and can differ per hospital or change later.

| Panel | URL | Who uses it |
| --- | --- | --- |
| Hospital | https://hospital.humaradoctor.in/dashboard/ | A hospital or clinic with its own doctors (OPD appointments, tokens) |
| Smart Clinic | https://hospital.humaradoctor.in/smart-clinic/dashboard | A medical shop or small clinic that books video consultations with online doctors for its patients |
| Smart Doctor | https://hospital.humaradoctor.in/smart-doctor/dashboard | A doctor who takes those video consultations and earns per consultation |
| Franchise | https://franchise.humaradoctor.in/app/dashboards/franchisee/ | A regional franchisee who oversees the hospitals, doctors and smart clinics in their area |

How they fit together:
- A hospital books appointments for its own doctors.
- Patients can also book themselves by scanning the hospital's QR code.
- A smart clinic pays from its wallet to book a video consultation.
- A smart doctor from the matching pool accepts it, does the call, writes the prescription and gets paid into their wallet.
- The franchisee sees the numbers and revenue for their area.
- An admin (panel not seen) verifies smart clinics and smart doctors, and approves doctor withdrawals.

## 1. Hospital panel

Menu: Dashboard, Appointments, Doctors, Services, Show Bar Code, Report, Refer By Person, Notifications, Patient announcement, History. The profile menu has Profile, Help & Support and Log Out. The header has a QR shortcut, dark mode, fullscreen and notifications.

### Set up services first (only for doctors who bill by service)
**Services**
1. **+ Add Category**: a category name, e.g. "MD Physician".
2. **+ Add Service**: pick the category, then type a service name, e.g. "OPD".

Services can be edited and deleted from the same page.

### Add a doctor
Go to **Doctors → Add Doctor**.
1. Choose how the doctor charges:
   - **Services**: tick services from the Services list and set a Normal Fee and an Emergency Fee (₹) for each.
   - **Appointment**: one Appointment Fee and one Emergency Fee.
2. Fill in **Doctor Name**\*, Mobile, **Qualification**\* and **Specialist**\*.
3. Pick an **Appointment Type**\*:
   - **Token Based**: needs **Max Appointments Per Day**\*. You can also switch on the **Live Token System**.
   - **Slot Based**: needs **Time Per Slot (min)**\* and **Time Per Patient (min)**\*.
4. Set **OPD Time** and **OPD Booked Time** for each weekday, Monday to Sunday. Each day can have several slots, each with a start and end time (**+ Add Slot** / **Remove**).
5. Press **Add Doctor**.

The Doctors list shows name, specialization, degree, mobile and max appointments per day, with View Doctor, Edit and Delete. **View Doctor** shows availability, appointment type, live token status, OPD times and the services with their prices.

### Book an appointment (hospital side)
Use **Dashboard → Create Appointment** or **Appointments → Create Appointment**.
1. Tick **Emergency?** if needed (the emergency fee applies).
2. Enter the patient: Phone Number, Patient Name, Gender, Age, Address.
3. Set the **Appointment Date**. It defaults to today.
4. Pick the doctor in **Select Doctor**, and optionally a Guardian and a **Refer By Person**.
5. Choose the **Payment Type**\*: Cash Payment, Online Payment or Free. Optionally add a Discount (₹) and Notes/Symptoms.
6. For a doctor who bills by service, tick one or more services under **Select Services**. For an appointment-fee doctor, the consultant fee and total are shown.
7. Press **Book Appointment**. A token-based doctor gives the patient a token number (TOKEN #1, #2…). The patient gets an "Appointment Booked Successfully" notification, and "Payment Successful" when paid online.

### Other pages
- **Appointments**: filter by patient name, status (Booked, In Progress, Completed, Cancelled), doctor and date range. Export with Copy, CSV, Excel, PDF or Print. **View Details** shows the token, patient, doctor, guardian, refer-by, payment method, fee with discount, notes, status, services, a **next visit date** that can be set, and the prescription (medicine, dosage pattern such as Morning before food, and duration). The prescription entry screen was not found in the hospital panel; it is probably in the doctor's app.
- **Show Bar Code**: the hospital's QR code. Patients scan it to book an appointment themselves, and it can be downloaded to print. The franchise dashboard counts "appointments by QR" separately from "appointments by hospital".
- **Report**: pick a date range, a type (View Appointment History, Total Number of visit patient, Payment Reports, Refer By Person) and optionally a doctor, then **Generate Report**.
- **Refer By Person**: people who refer patients. Each one has a name and a charge (₹) per appointment-fee doctor and per service. The charge is used in the Refer By Person report.
- **Patient announcement**: send all patients a title, a message and an optional image (up to 2 MB).
- **History**: search a patient by name or mobile (at least 2 characters) to see their visits and the date of the last one.
- **Notifications**: booking and payment notifications.
- **Profile** ("Complete Hospital Profile"): hospital name, mobile, address, state, district and profile photo (JPG, PNG or GIF, up to 5 MB).

## 2. Smart Clinic panel

For a medical shop or small clinic. The account works only after admin approval: the shop licence or registration certificate is uploaded for verification, and the clinic gets a "Clinic Approved" notification.

Menu: Dashboard, Patients, Wallet, Consultations, Notifications. The profile shows clinic name, mobile, owner, address, city, state, district and documents.

- **Dashboard**: today's consultations, **Book now**, wallet balance, cashback earned, total patients and verification status.
- **Wallet**: add money through Razorpay (UPI, cards, netbanking). Quick amounts are ₹250, ₹500, ₹1,000 and ₹2,000, or type any amount, with an optional note. The wallet is credited only after the payment is verified on the server. The ledger shows top-ups, consultation fee debits and cashback credits. A "Wallet Balance Low" alert is sent after bookings.
- **Patients**: search by name or mobile. The patient profile has Edit, Unlink and **Book Consultation**, and the full consultation history with prescriptions and reports, with Download, Share and Print.
- **Consultations**: the list can be filtered by status (Waiting for doctor, Accepted, Rejected, Doctor unavailable, Clinic unavailable, Cancelled, In call, Call ended, Completed) and date. **Quick view** opens the prescription with Download PDF, Share and Print.

### Book a video consultation
Go to **Consultations → Book Consultation**, or use **Book now** on the dashboard.
1. Patient details: **Patient mobile**\* (10 digits), **Full name**\*, Age, Gender, Address.
2. Consultation details:
   - Preferred consultation languages (English, Hindi; optional).
   - **Category pool**\*. In the demo: General Pool ₹120, Specialist Pool ₹500, Premium Pool ₹600. A pool shows "Unavailable" when no doctor in it is online.
   - **Symptoms**\*.
   - Optional reports: images or PDF, up to 5 files, 10 MB each.
3. Press **Create & Book Consultation**. The request goes to the online smart doctors in that pool:
   - **Waiting for doctor**, then **Accepted**, then **In call** (video), then **Completed**.
   - If nobody accepts in time, the status becomes **Doctor unavailable**.
   - On completion the fee is debited from the wallet, cashback is credited and the prescription is ready.

## 3. Smart Doctor panel

For an online doctor. The account works only after admin verification: the degree certificate and medical council registration certificate are uploaded, and the doctor gets a "Doctor Verified" notification. Each doctor belongs to a category pool, e.g. General Pool.

Menu: Dashboard, Requests, Wallet, Notifications. The header has an **Availability On/Off** switch: requests come only while it is On.

- **Dashboard**: wallet balance, total earnings, recent consultations and missed consultations.
- **Requests**: consultation history, plus **Missed Requests** (rejected or not answered in time). When the doctor does not answer in time, they get a "Missed Consultation Request" notification.
- **Consultation review**: the patient's symptoms and uploaded reports, and the prescription (symptoms, diagnosis, advice/notes). It also shows call duration, the doctor's payout and the patient's earlier consultations. **Download All PDF** saves it.
- **Wallet**: available balance, total earned, withdrawn and pending. **Request Withdrawal** pays out to the UPI ID or bank account in the profile. An admin reviews each withdrawal; until then the money shows as pending. The earning history adds one line per consultation.
- **Profile**:
  - Name, mobile, state, district, languages, registration number, degree, specialty and experience.
  - Category pool and its rate per consultation.
  - Payout details (UPI ID, or account number, IFSC and account holder) and documents.

## 4. Franchise panel

For a regional franchisee. It is mostly a view of the franchisee's area. It has no add-doctor or booking form: hospitals add their own doctors. It has Active on/off switches on hospitals and doctors.

Menu: Dashboard, Hospitals, Doctors, Appointments, Patients, Smart Clinics. The profile menu has Profile and Log Out.

- **Dashboard** (month and year filter):
  - Top doctors by revenue, and the top smart doctor or clinic.
  - Totals: doctors, patients, hospitals, smart clinics.
  - Smart clinic numbers: video consultant commission, completed consultations.
  - Total revenue, appointments by QR vs by hospital, and today's, monthly and yearly revenue.
- **Hospitals**:
  - Filter by name, state, district and date range. Each row shows revenue and an Active switch.
  - **View Details** shows address, contact, platform fee (global setting or custom), whether QR is active, whether the profile is complete, notify on booking, and the created and updated dates.
- **Doctors**:
  - Search, and an Active switch on each doctor.
  - **View** shows degree, specialization, hospital, appointment fee and type, max per day, token limit, live token status, the doctor's barcode or QR, services with prices, and OPD times.
- **Appointments**: filter by hospital, doctor, status (Booked, Completed, Cancelled, In Progress) and date. Rows show the token or slot.
- **Patients**: list with View.
- **Smart Clinics**: the clinics assigned to the franchisee, with a verification filter (Pending, Approved, Rejected, Suspended).

## Not seen yet
- The admin panel: verification, withdrawal approval, pool prices, platform fee.
- The patient app or the page opened by the QR code.
- The doctor app where hospital doctors write prescriptions.
- How hospitals, smart clinics, smart doctors and franchisees sign up.
