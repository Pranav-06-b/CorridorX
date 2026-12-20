https://corridorxproto.vercel.app/


# CorridorX


## Emergency Mobility Communication Network

  Preparing traffic before an emergency vehicle reaches the intersection.  

CorridorX is an emergency mobility technology initiative focused on reducing delays faced by ambulances at congested road intersections.

The platform aims to connect emergency vehicles with roadside infrastructure through a coordinated digital system that provides advance alerts to road users.

Instead of relying only on sirens or reacting when an ambulance is already at an intersection, CorridorX is designed to notify people ahead of its arrival so they have time to prepare and clear the required path.

## The Problem

Ambulances can lose valuable time at congested intersections. Drivers may not hear an approaching siren, may not know which direction the ambulance is coming from, or may not have enough time to clear the road.

Existing emergency traffic arrangements can also depend on manual coordination and are difficult to extend to every routine ambulance journey.

## Our Approach

CorridorX proposes a connected system combining ambulance tracking, route intelligence and roadside notification infrastructure.

The platform is designed to:

- Track authorised ambulances using GPS.
- Identify upcoming signalised intersections along an ambulance's route.
- Estimate the ambulance's arrival time at each intersection.
- Send targeted alerts to relevant roadside devices.
- Notify nearby road users through digital displays and audio-visual warning devices.
- Help traffic prepare before the ambulance reaches the intersection.

CorridorX is designed to work alongside existing traffic signals, not replace or independently control them.

## How It Works

1.   Ambulance Registration and Tracking  

   An authorised ambulance uses the CorridorX application to share its live location and intended route.

2.   Route Identification  

   The backend identifies upcoming intersections along the ambulance's route.

3.   ETA Calculation  

   The system estimates when the ambulance is expected to reach each selected intersection.

4.   Targeted Emergency Alerts  

   Alerts are sent to the relevant roadside notification devices based on the ambulance's location and route.

5.   Traffic Preparation  

   Road users receive advance visual and audio warnings and can prepare to give way.

6.   Emergency Vehicle Movement  

   The ambulance proceeds through a traffic environment that has been given an opportunity to prepare for its arrival.

## Core Components

### 1. Ambulance Application

A dedicated interface for authorised ambulance operations, including route selection and live location sharing.

### 2. Route and ETA Engine

Processes ambulance location data, identifies upcoming intersections and estimates arrival times.

### 3. Emergency Alert Management

Coordinates the timing and delivery of alerts to the appropriate roadside devices.

### 4. Roadside Notification Infrastructure

The proposed intersection setup includes:

- Outdoor digital LED display.
- Flashing visual notification devices.
- Audio warning devices.
- Controller and communication hardware.

### 5. Monitoring and Management

A platform for monitoring ambulance activity, intersection devices and emergency alert events.

## Technology

The project is being developed around a web-based application architecture.

### Frontend

- React
- Vite
- JavaScript
- CSS

### System Capabilities

- Ambulance location tracking.
- Route and intersection mapping.
- ETA-based alert coordination.
- Emergency journey management.
- Hospital and intersection data management.
- Roadside device communication.

The exact backend, database, mapping and deployment technologies depend on the implementation in the repository.

## Getting Started

### Prerequisites

- Node.js
- npm
- Git

### Installation

Clone the repository:

```bash
git clone YOUR_REPOSITORY_URL
```

Navigate to the project directory:

```bash
cd corridorx
```

Install dependencies:

```bash
npm install
```

Start the development server:

```bash
npm run dev
```

Open the local URL displayed in your terminal to access the application.

### Production Build

Create a production build:

```bash
npm run build
```

Preview the production build locally:

```bash
npm run preview
```

## Development Status

CorridorX is an early-stage project under development.

Current work is focused on building and refining the software platform, validating its core workflows and preparing the system for controlled real-world testing.

The proposed initial pilot includes:

- 10 participating ambulances.
- 5 selected intersections in Pune.
- Measurement of intersection delays, alert lead time, traffic clearance events and system reliability.

The pilot is a proposed validation plan, not a completed deployment.

## Future Scope

Potential future development includes:

- Integration with roadside IoT notification devices.
- Vehicle-to-Infrastructure (V2I) communication.
- Vehicle-to-Vehicle (V2V) emergency alerts.
- Crash detection and emergency response coordination.
- Hospital and ambulance operator integrations.
- Traffic analytics and intelligent route assistance.
- Integration with urban traffic management systems.

These are planned development directions and are not all part of the current implementation.

## Our Objective

To make advance emergency-vehicle awareness a part of urban road infrastructure, helping road users prepare for approaching ambulances and supporting faster emergency movement through congested intersections.

## Project Information

  Project:   CorridorX

  Category:   Emergency Mobility Technology

  Developed by:   Pranav Bharam and Ankit Kharche

  Website:  (https://corridorxproto.vercel.app/) 

---

This project is under active development. Features, integrations and deployment configurations may evolve as development and validation progress.
