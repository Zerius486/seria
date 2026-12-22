pub mod checksum;
pub mod custom_struct;
pub mod firewater;
pub mod justfloat;
pub mod raw_data;
pub mod regex_kv;
pub mod tx_template;

use crate::error::AppError;
use custom_struct::{CustomStructParser, StructSchema};
use firewater::FireWaterParser;
use justfloat::JustFloatParser;
use raw_data::RawDataParser;
use regex_kv::RegexKvParser;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum StreamProtocol {
    #[default]
    JustFloat,
    FireWater,
    RegexKv,
    CustomStruct,
    RawData,
}

#[derive(Debug)]
pub enum FrameDecoder {
    JustFloat(JustFloatParser),
    FireWater(FireWaterParser),
    RegexKv(RegexKvParser),
    CustomStruct(CustomStructParser),
    RawData(RawDataParser),
}

impl FrameDecoder {
    pub fn try_new(
        protocol: StreamProtocol,
        regex_pattern: Option<&str>,
        struct_schema: Option<StructSchema>,
        echo_parsed_lines: bool,
    ) -> Result<Self, AppError> {
        match protocol {
            StreamProtocol::JustFloat => Ok(Self::JustFloat(JustFloatParser::new())),
            StreamProtocol::FireWater => Ok(Self::FireWater(FireWaterParser::new(echo_parsed_lines))),
            StreamProtocol::RegexKv => {
                RegexKvParser::new(regex_pattern, echo_parsed_lines)
                    .map(Self::RegexKv)
                    .map_err(AppError::Message)
            }
            StreamProtocol::CustomStruct => {
                Ok(Self::CustomStruct(CustomStructParser::new(
                    struct_schema.unwrap_or_default(),
                )))
            }
            StreamProtocol::RawData => Ok(Self::RawData(RawDataParser::new())),
        }
    }

    pub fn push_bytes(&mut self, data: &[u8]) -> (Vec<Vec<f32>>, Vec<String>) {
        match self {
            Self::JustFloat(p) => (p.push_bytes(data), Vec::new()),
            Self::FireWater(p) => p.push_bytes(data),
            Self::RegexKv(p) => p.push_bytes(data),
            Self::CustomStruct(p) => (p.push_bytes(data), Vec::new()),
            Self::RawData(p) => p.push_bytes(data),
        }
    }

    pub fn take_detected_names(&mut self) -> Option<Vec<String>> {
        match self {
            Self::JustFloat(_) | Self::RawData(_) => None,
            Self::FireWater(p) => p.take_detected_names(),
            Self::RegexKv(p) => p.take_detected_names(),
            Self::CustomStruct(p) => p.take_detected_names(),
        }
    }

    pub fn dropped_frames(&self) -> u64 {
        match self {
            Self::JustFloat(p) => p.dropped_segments,
            Self::FireWater(p) => p.dropped_segments,
            Self::RegexKv(p) => p.dropped_segments,
            Self::CustomStruct(p) => p.dropped_segments,
            Self::RawData(p) => p.dropped_segments,
        }
    }
}
