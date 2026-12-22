use serde::Serialize;
use serialport::{Location, SerialPortType};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortInfo {
    pub name: String,
    pub port_type: String,
    pub description: String,
    pub vid: Option<u16>,
    pub pid: Option<u16>,
    pub serial_number: Option<String>,
    pub manufacturer: Option<String>,
    pub product: Option<String>,
    pub interface: Option<u8>,
    pub location: Option<String>,
}

pub fn format_usb_location(loc: &Location) -> String {
    if loc.port_chain().is_empty() {
        loc.bus_id().to_string()
    } else {
        let chain = loc
            .port_chain()
            .iter()
            .map(|p| p.to_string())
            .collect::<Vec<_>>()
            .join(".");
        format!("{}:{chain}", loc.bus_id())
    }
}

pub fn enumerate_ports() -> Vec<PortInfo> {
    let mut list = vec![
        PortInfo {
            name: "MOCK://demo-6ch-1khz".into(),
            port_type: "mock".into(),
            description: "内置 1kHz 6 通道测试流 (CH0~CH5 JustFloat)".into(),
            vid: None,
            pid: None,
            serial_number: Some("SIM-001".into()),
            manufacturer: Some("seria".into()),
            product: Some("Virtual 6-Channel Stream".into()),
            interface: None,
            location: None,
        },
        PortInfo {
            name: "MOCK://imu-6ch-1khz".into(),
            port_type: "mock".into(),
            description: "内置 1kHz 6 通道振动/陀螺仪测试流 (CH0~CH5)".into(),
            vid: None,
            pid: None,
            serial_number: Some("SIM-002".into()),
            manufacturer: Some("seria".into()),
            product: Some("Virtual Vibration Stream".into()),
            interface: None,
            location: None,
        },
    ];

    if let Ok(ports) = serialport::available_ports() {
        for p in ports {
            let info = match p.port_type {
                SerialPortType::UsbPort(usb) => {
                    let mut desc = usb
                        .product
                        .clone()
                        .or_else(|| usb.manufacturer.clone())
                        .unwrap_or_else(|| format!("USB Serial {:04X}:{:04X}", usb.vid, usb.pid));
                    if let Some(iface) = usb.interface {
                        desc.push_str(&format!(" (IF{iface})"));
                    }
                    PortInfo {
                        name: p.port_name,
                        port_type: "usb".into(),
                        description: desc,
                        vid: Some(usb.vid),
                        pid: Some(usb.pid),
                        serial_number: usb.serial_number,
                        manufacturer: usb.manufacturer,
                        product: usb.product,
                        interface: usb.interface,
                        location: usb.location.as_ref().map(format_usb_location),
                    }
                }
                SerialPortType::PciPort => PortInfo {
                    name: p.port_name,
                    port_type: "pci".into(),
                    description: "PCI Serial Port".into(),
                    vid: None,
                    pid: None,
                    serial_number: None,
                    manufacturer: None,
                    product: None,
                    interface: None,
                    location: None,
                },
                _ => PortInfo {
                    name: p.port_name,
                    port_type: "unknown".into(),
                    description: "Serial Port".into(),
                    vid: None,
                    pid: None,
                    serial_number: None,
                    manufacturer: None,
                    product: None,
                    interface: None,
                    location: None,
                },
            };
            list.push(info);
        }
    }

    list
}
