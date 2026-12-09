use serde::Serialize;
use serialport::SerialPortType;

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
        },
    ];

    if let Ok(ports) = serialport::available_ports() {
        for p in ports {
            let info = match p.port_type {
                SerialPortType::UsbPort(usb) => PortInfo {
                    name: p.port_name,
                    port_type: "usb".into(),
                    description: usb
                        .product
                        .clone()
                        .or_else(|| usb.manufacturer.clone())
                        .unwrap_or_else(|| format!("USB Serial {:04X}:{:04X}", usb.vid, usb.pid)),
                    vid: Some(usb.vid),
                    pid: Some(usb.pid),
                    serial_number: usb.serial_number,
                    manufacturer: usb.manufacturer,
                    product: usb.product,
                },
                SerialPortType::PciPort => PortInfo {
                    name: p.port_name,
                    port_type: "pci".into(),
                    description: "PCI Serial Port".into(),
                    vid: None,
                    pid: None,
                    serial_number: None,
                    manufacturer: None,
                    product: None,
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
                },
            };
            list.push(info);
        }
    }

    list
}
