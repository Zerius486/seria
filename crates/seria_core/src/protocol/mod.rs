pub mod checksum;
pub mod custom_struct;
pub mod firewater;
pub mod justfloat;
pub mod regex_kv;

use custom_struct::{CustomStructParser, StructSchema};
use firewater::FireWaterParser;
use justfloat::JustFloatParser;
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
}

#[derive(Debug)]
pub enum FrameDecoder {
    JustFloat(JustFloatParser),
    FireWater(FireWaterParser),
    RegexKv(RegexKvParser),
    CustomStruct(CustomStructParser),
}

impl FrameDecoder {
    pub fn new(
        protocol: StreamProtocol,
        regex_pattern: Option<&str>,
        struct_schema: Option<StructSchema>,
    ) -> Self {
        match protocol {
            StreamProtocol::JustFloat => Self::JustFloat(JustFloatParser::new()),
            StreamProtocol::FireWater => Self::FireWater(FireWaterParser::new()),
            StreamProtocol::RegexKv => Self::RegexKv(RegexKvParser::new(regex_pattern)),
            StreamProtocol::CustomStruct => {
                Self::CustomStruct(CustomStructParser::new(struct_schema.unwrap_or_default()))
            }
        }
    }

    pub fn push_bytes(&mut self, data: &[u8]) -> (Vec<Vec<f32>>, Vec<String>) {
        match self {
            Self::JustFloat(p) => (p.push_bytes(data), Vec::new()),
            Self::FireWater(p) => p.push_bytes(data),
            Self::RegexKv(p) => p.push_bytes(data),
            Self::CustomStruct(p) => (p.push_bytes(data), Vec::new()),
        }
    }

    pub fn dropped_frames(&self) -> u64 {
        match self {
            Self::JustFloat(p) => p.dropped_segments,
            Self::FireWater(p) => p.dropped_segments,
            Self::RegexKv(p) => p.dropped_segments,
            Self::CustomStruct(p) => p.dropped_segments,
        }
    }
}
