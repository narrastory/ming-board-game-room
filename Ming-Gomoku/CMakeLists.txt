cmake_minimum_required(VERSION 3.22)
project(ming_gomoku LANGUAGES CXX)

find_package(Threads REQUIRED)
add_library(gomoku_core STATIC cpp/board.cpp cpp/search.cpp)
target_include_directories(gomoku_core PUBLIC cpp)
target_compile_features(gomoku_core PUBLIC cxx_std_20)
target_link_libraries(gomoku_core PUBLIC Threads::Threads)
set_target_properties(gomoku_core PROPERTIES POSITION_INDEPENDENT_CODE ON)

include(CTest)
if(BUILD_TESTING)
    foreach(test IN ITEMS board search)
        add_executable(${test}_test tests/${test}_test.cpp)
        target_link_libraries(${test}_test PRIVATE gomoku_core)
        add_test(NAME ${test} COMMAND ${test}_test)
    endforeach()
endif()

option(GOMOKU_BUILD_PYTHON "Build the Python bindings" OFF)
if(GOMOKU_BUILD_PYTHON)
    find_package(Python 3.10 REQUIRED COMPONENTS Interpreter Development.Module)
    find_package(pybind11 CONFIG QUIET)
    Python_add_library(_native MODULE WITH_SOABI cpp/python_bindings.cpp)
    target_link_libraries(_native PRIVATE gomoku_core)
    # Place the extension inside the package so `import ming_gomoku` finds it without installation.
    set_target_properties(_native PROPERTIES LIBRARY_OUTPUT_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/ming_gomoku"
        LIBRARY_OUTPUT_DIRECTORY_RELEASE "${CMAKE_CURRENT_SOURCE_DIR}/ming_gomoku"
        RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/ming_gomoku"
        RUNTIME_OUTPUT_DIRECTORY_RELEASE "${CMAKE_CURRENT_SOURCE_DIR}/ming_gomoku")
    if(TARGET pybind11::headers)
        target_link_libraries(_native PRIVATE pybind11::headers)
    else()
        # Use the headers shipped with PyTorch when pybind11 is absent as a separate package.
        execute_process(
            COMMAND "${Python_EXECUTABLE}" -c
                    "import importlib.util; from pathlib import Path; t = importlib.util.find_spec('torch'); print(Path(t.origin).parent / 'include' if t else '')"
            OUTPUT_VARIABLE torch_headers OUTPUT_STRIP_TRAILING_WHITESPACE
        )
        if(NOT EXISTS "${torch_headers}/pybind11/pybind11.h")
            message(FATAL_ERROR "Install pybind11 or select a Python environment that includes PyTorch headers.")
        endif()
        target_include_directories(_native SYSTEM PRIVATE "${torch_headers}")
    endif()
    if(MINGW)
        target_link_options(_native PRIVATE -static-libgcc -static-libstdc++)
    endif()
    if(BUILD_TESTING)
        add_test(NAME python_integration
            COMMAND "${Python_EXECUTABLE}" -B -m unittest discover -s tests -t .
            WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}")
        set_tests_properties(python_integration PROPERTIES
            ENVIRONMENT_MODIFICATION "PYTHONPATH=path_list_prepend:${CMAKE_CURRENT_SOURCE_DIR}")
    endif()
endif()
