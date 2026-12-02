import React from 'react'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import Homepage from './pages/Homepage'
import UavPage from './pages/UavPage'
import ScanMapPage from './pages/ScanMapPage'
import ManualFlightPage from './pages/ManualFlightPage'
import CreateRoutePage from './pages/CreateRoutePage'
import OutdoorRoutePage from './pages/OutdoorRoutePage'
import InspectPage from './pages/InspectPage'
import OutdoorInspectPage from './pages/OutdoorInspectPage'
import MapRoutePage from './pages/MapRoutePage'
import FlightLogPage from './pages/FlightLogPage'
import InspectionDataPage from './pages/InspectionDataPage'
import UserGuidePage from './pages/UserGuidePage'
import { WsProvider } from './ws/WsProvider'
import GlobalUavAlertFloat from './components/GlobalUavAlertFloat'
import GlobalInspectCompleteModal from './components/GlobalInspectCompleteModal'

function App() {
  return (
    <WsProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Homepage />} />
          <Route path="/uav" element={<UavPage />} />
          <Route path="/scan-map" element={<ScanMapPage />} />
          <Route path="/manual-flight" element={<ManualFlightPage />} />
          <Route path="/create-route" element={<CreateRoutePage />} />
          <Route path="/outdoor-route" element={<OutdoorRoutePage />} />
          <Route path="/inspect" element={<InspectPage />} />
          <Route path="/outdoor-inspect" element={<OutdoorInspectPage />} />
          <Route path="/map-route" element={<MapRoutePage />} />
          <Route path="/flight-log" element={<FlightLogPage />} />
          <Route path="/inspection-data" element={<InspectionDataPage />} />
          <Route path="/guide" element={<UserGuidePage />} />
        </Routes>
        <GlobalUavAlertFloat />
        <GlobalInspectCompleteModal />
      </BrowserRouter>
    </WsProvider>
  )
}

export default App

