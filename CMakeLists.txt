cmake_minimum_required(VERSION 3.22)
project(ming_quoridor LANGUAGES CXX)
find_package(Threads REQUIRED)

add_library(quoridor_core STATIC cpp/board.cpp cpp/search.cpp)
target_include_directories(quoridor_core PUBLIC cpp)
target_compile_features(quoridor_core PUBLIC cxx_std_20)
target_link_libraries(quoridor_core PUBLIC Threads::Threads)
set_target_properties(quoridor_core PROPERTIES POSITION_INDEPENDENT_CODE ON)

option(QUORIDOR_BUILD_PYTHON "Build Python bindings for batched model inference" OFF)
if(QUORIDOR_BUILD_PYTHON)
    find_package(Python 3.10 REQUIRED COMPONENTS Interpreter Development.Module)
    find_package(pybind11 CONFIG QUIET)
    Python_add_library(_native MODULE WITH_SOABI cpp/python_bindings.cpp)
    # Place the extension inside the package so `import ming_quoridor` finds it without PYTHONPATH.
    set_target_properties(_native PROPERTIES LIBRARY_OUTPUT_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/ming_quoridor"
                                             RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/ming_quoridor")
    target_link_libraries(_native PRIVATE quoridor_core)

    if(TARGET pybind11::headers)
        target_link_libraries(_native PRIVATE pybind11::headers)
    else()
        execute_process(
            COMMAND "${Python_EXECUTABLE}" -c
                    "import importlib.util; from pathlib import Path; torch = importlib.util.find_spec('torch'); print(Path(torch.origin).parent / 'include' if torch else '')"
            OUTPUT_VARIABLE quoridor_torch_headers
            OUTPUT_STRIP_TRAILING_WHITESPACE
        )
        if(NOT EXISTS "${quoridor_torch_headers}/pybind11/pybind11.h")
            message(FATAL_ERROR "Install pybind11 (pip install pybind11) or select a Python environment with PyTorch headers.")
        endif()
        target_include_directories(_native SYSTEM PRIVATE "${quoridor_torch_headers}")
    endif()
    if(MINGW)
        target_link_options(_native PRIVATE -static-libgcc -static-libstdc++)
    endif()
endif()
